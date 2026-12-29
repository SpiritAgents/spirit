import { bindImageGeneration } from "@spiritagent/image-generate/provider";
import { createOpenAI } from "@ai-sdk/openai";
import type { ToolSet } from "ai";

import type {
  JsonObject,
  ModelCapability,
  ModelProfile,
  ProviderImplementation,
  ProviderInstance,
  ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readBaseUrl,
  readBoolean,
  readCatalogArrayField,
  readNonEmptyString,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createOpenAiImagesPreset } from "./images.js";
import {
  createResponsesPreset,
  includeResponsesToolDefinitions,
} from "@spiritagent/provider/presets/responses";

export const OPENAI_PROVIDER_ID = "openai";
export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";

const IMAGE_GENERATION_MODEL_PATTERN = /^(?:(?:chat)?gpt-image-|dall-e-)/iu;
const NON_CONVERSATIONAL_MODEL_PATTERN =
  /^(?:tts-|whisper-|text-embedding-|(?:omni|text)-moderation|sora-|gpt-live-|gpt-3\.5-turbo-instruct(?:-|$)|(?:babbage|davinci)-002(?:-|$))|-(?:tts|transcribe|realtime|audio)(?:-|$)/iu;

export interface OpenAiProviderConfig {
  baseUrl: string;
  webSearchEnabled: boolean;
}

export function readOpenAiProviderConfig(config: JsonObject): OpenAiProviderConfig {
  const baseUrl = readBaseUrl(config, DEFAULT_OPENAI_BASE_URL);
  const webSearchEnabled = readBoolean(config.webSearchEnabled) ?? true;
  return { baseUrl, webSearchEnabled };
}

export function parseOpenAiCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = readCatalogArrayField(payload, "data", "OpenAI catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const id = readNonEmptyString(asRecord(item)?.id);
    if (!id || seen.has(id) || NON_CONVERSATIONAL_MODEL_PATTERN.test(id)) {
      continue;
    }
    seen.add(id);

    const fallbackCaps: ModelCapability[] = IMAGE_GENERATION_MODEL_PATTERN.test(id)
      ? /^dall-e-/iu.test(id)
        ? ["imageGeneration"]
        : ["image", "imageGeneration"]
      : ["languageModel"];
    const known = fallbackCaps.includes("languageModel")
      ? describeModelFromKnowledge(id, fallbackCaps)
      : undefined;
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

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "OpenAI API key is not configured.");

  const toolClient = createOpenAI({
    baseURL: parsed.baseUrl,
    apiKey: "placeholder",
    fetch: ctx.fetch,
  });

  const responses = createResponsesPreset(ctx, {
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
    storedState: false,
    reasoningSummary: "auto",
    buildExtraTools: (request): ToolSet | undefined => {
      if (!parsed.webSearchEnabled || !includeResponsesToolDefinitions(request.purpose)) {
        return undefined;
      }
      return {
        web_search: toolClient.tools.webSearch(),
      };
    },
  });

  const imageGeneration = createOpenAiImagesPreset(ctx, {
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${parsed.baseUrl}/models`,
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal,
      label: "OpenAI models request",
    });
  }

  return {
    chat: responses.chat,
    jsonSchema: responses.jsonSchema,
    modelCapabilities: {
      imageGeneration: bindImageGeneration(imageGeneration),
    },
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
};

export function activate() {
  return {
    providers: {
      [OPENAI_PROVIDER_ID]: openaiProvider,
    },
  };
}
