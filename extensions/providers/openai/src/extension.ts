import { createOpenAI } from "@ai-sdk/openai";
import type { ToolSet } from "ai";

import {
  classifyHttpStatus,
  ProviderContractError,
  type JsonObject,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createOpenAiImagesPreset } from "@spiritagent/provider/presets/openai-images";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import { DEFAULT_OPENAI_BASE_URL, migrateLegacyOpenAiConfig } from "./migrate.js";

export const OPENAI_PROVIDER_ID = "openai";

const IMAGE_GENERATION_MODEL_PATTERN = /^(?:gpt-image-|dall-e-)/iu;

export interface OpenAiProviderConfig {
  baseUrl: string;
  webSearchEnabled: boolean;
}

export function readOpenAiProviderConfig(config: JsonObject): OpenAiProviderConfig {
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (rawBaseUrl || DEFAULT_OPENAI_BASE_URL).replace(/\/+$/u, "");
  const webSearchEnabled =
    typeof config.webSearchEnabled === "boolean" ? config.webSearchEnabled : true;
  return { baseUrl, webSearchEnabled };
}

export function parseOpenAiCatalogPayload(payload: unknown): ModelProfile[] {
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

    const fallbackCaps: ModelCapability[] = IMAGE_GENERATION_MODEL_PATTERN.test(id)
      ? ["imageGeneration"]
      : ["languageModel"];
    const known = describeModelFromKnowledge(id, fallbackCaps);
    if (known) {
      profiles.push(known);
    } else {
      profiles.push({
        name: id,
        capabilities: fallbackCaps,
      });
    }
  }
  return profiles;
}

function createOpenAiInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readOpenAiProviderConfig(ctx.config);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "OpenAI API key is not configured.",
      });
    }
    return key;
  };

  const toolClient = createOpenAI({
    baseURL: parsed.baseUrl,
    apiKey: "placeholder",
    fetch: ctx.fetch,
  });

  const responses = createResponsesPreset(ctx, {
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
    storedState: true,
    reasoningSummary: "auto",
    buildExtraTools: (request): ToolSet | undefined => {
      if (!parsed.webSearchEnabled || request.purpose !== "agent") {
        return undefined;
      }
      return {
        web_search: toolClient.tools.webSearch(),
      };
    },
    isProviderBuiltinToolName: (name) => name === "web_search" || name === "code_interpreter",
    providerBuiltinToolLabel: (name) =>
      name === "web_search"
        ? "Web Search"
        : name === "code_interpreter"
          ? "Code Interpreter"
          : name,
  });

  const imageGeneration = createOpenAiImagesPreset(ctx, {
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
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
          message: `Failed to reach OpenAI models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `OpenAI models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: responses.chat,
    jsonSchema: responses.jsonSchema,
    imageGeneration,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseOpenAiCatalogPayload(payload);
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

export const openaiProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createOpenAiInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyOpenAiConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [OPENAI_PROVIDER_ID]: openaiProvider,
    },
  };
}
