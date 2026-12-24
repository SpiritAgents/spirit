import { createGoogle, type GoogleLanguageModelOptions } from "@ai-sdk/google";
import type { LanguageModel } from "ai";
import { bindImageGeneration } from "@spiritagent/image-generate/provider";
import { bindVideoGeneration } from "@spiritagent/video-generate/provider";

import {
  ProviderContractError,
  type JsonObject,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readBaseUrl,
  readCatalogArrayField,
  readNonEmptyString,
  readPositiveInteger,
  readStringArray,
  requireCredential,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import {
  createGeminiImageGeneration,
  createVeoVideoGeneration,
  googleMediaProfile,
} from "./media.js";

export const GOOGLE_PROVIDER_ID = "google";
export const DEFAULT_GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

const GOOGLE_GEMINI_HOST = "generativelanguage.googleapis.com";
const GEMINI_LOWEST_EFFORT_ORDER = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export function resolveGoogleServiceTier(
  serviceTier: string | undefined,
): GoogleLanguageModelOptions["serviceTier"] | undefined {
  switch (serviceTier) {
    case "default":
    case "standard":
      return "standard";
    case "flex":
      return "flex";
    case "priority":
      return "priority";
    default:
      return undefined;
  }
}

/**
 * Some Gemini models reject a zero budget or minimal thinking level. When thinking is off,
 * use the lowest effort the model accepts.
 */
export function resolveLowestAllowedGeminiEffort(
  modelName: string,
  profile?: ModelProfile,
): string | undefined {
  const allowed = profile?.effort?.values ?? describeModelFromKnowledge(modelName)?.effort?.values;
  if (allowed && allowed.length > 0) {
    for (const candidate of GEMINI_LOWEST_EFFORT_ORDER) {
      if (allowed.includes(candidate)) {
        return candidate;
      }
    }
    return allowed[0];
  }
  const major = parseGeminiMajorVersion(modelName);
  if (major === undefined) {
    return undefined;
  }
  return major >= 3 ? "low" : "none";
}

export interface GoogleProviderConfig {
  baseUrl: string;
}

export function readGoogleProviderConfig(config: JsonObject): GoogleProviderConfig {
  const baseUrl = readBaseUrl(config, DEFAULT_GOOGLE_BASE_URL).replace(/\/openai$/iu, "");
  return { baseUrl };
}

export function isGoogleGeminiGenerativeLanguageApiBase(baseUrl: string): boolean {
  const trimmed = stripTrailingSlashes(baseUrl.trim());
  if (!trimmed) {
    return false;
  }
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" && url.hostname === GOOGLE_GEMINI_HOST;
  } catch {
    return false;
  }
}

export function googleNativeModelsListUrl(
  baseUrl: string,
  options: { pageSize?: number; pageToken?: string } = {},
): string {
  const normalized = stripTrailingSlashes(baseUrl.trim()).replace(/\/openai$/iu, "");
  const root =
    isGoogleGeminiGenerativeLanguageApiBase(normalized) && !normalized.endsWith("/v1beta")
      ? DEFAULT_GOOGLE_BASE_URL
      : normalized || DEFAULT_GOOGLE_BASE_URL;
  const url = new URL(`${root}/models`);
  url.searchParams.set("pageSize", String(options.pageSize ?? 1000));
  if (options.pageToken && options.pageToken.trim().length > 0) {
    url.searchParams.set("pageToken", options.pageToken.trim());
  }
  return url.toString();
}

function extractBareGeminiModelId(model: string): string {
  const normalized = model.trim().toLowerCase();
  const slashIndex = normalized.lastIndexOf("/");
  return slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
}

export function parseGeminiMajorVersion(model: string): number | undefined {
  const bareId = extractBareGeminiModelId(model);
  const match = /^gemini-(\d+)/u.exec(bareId);
  if (!match) {
    return undefined;
  }
  const major = Number(match[1]);
  return Number.isInteger(major) ? major : undefined;
}

function usesGeminiThinkingLevel(model: string): boolean {
  const major = parseGeminiMajorVersion(model);
  if (major !== undefined && major >= 3) {
    return true;
  }
  return /^gemini-helium(?:$|[-_.])/u.test(extractBareGeminiModelId(model));
}

/**
 * Gemini thinking configuration: Gemini 3+ and unversioned Gemini Helium use `thinkingLevel`;
 * earlier generations use `thinkingBudget`. `effort` passes through verbatim from host-resolved knobs.
 */
export function buildGeminiThinkingConfigForEffort(
  model: string,
  effort: string | undefined,
): GoogleLanguageModelOptions["thinkingConfig"] | undefined {
  if (effort === undefined) {
    return undefined;
  }

  if (usesGeminiThinkingLevel(model)) {
    switch (effort) {
      case "minimal":
        return { thinkingLevel: "minimal" };
      case "low":
      case "medium":
      case "high":
      case "xhigh":
        return { thinkingLevel: effort, includeThoughts: true };
      default:
        return undefined;
    }
  }

  switch (effort) {
    case "none":
      return { thinkingBudget: 0 };
    case "low":
      return { thinkingBudget: 1024, includeThoughts: true };
    case "medium":
      return { thinkingBudget: 4096, includeThoughts: true };
    case "high":
      return { thinkingBudget: 8192, includeThoughts: true };
    default:
      return undefined;
  }
}

// generateContent also serves speech and other specialized output models.
// Their names can share the prefix of a known language model.
function unsupportedOutput(name: string): boolean {
  return /(?:^|[-_.])(?:tts|stt|speech|native-audio|live-translate|transcri(?:be|ption)|embed(?:ding)?s?|lyria|music|imagen|moderation|rerank(?:er)?|omni|decision)(?:$|[-_.])/iu.test(
    name,
  );
}

function describeGoogleChat(name: string, inputs?: string[]): ModelProfile | undefined {
  const modalities = inputs
    ? inputs.filter((input) => input === "image" || input === "audio" || input === "video")
    : /^gemini-(?:[2-9](?:\.\d+)?|helium)(?:-|$)/iu.test(name)
      ? ["image"]
      : [];
  const capabilities = ["languageModel", ...modalities];
  return (
    describeModelFromKnowledge(name, capabilities) ?? (inputs ? { name, capabilities } : undefined)
  );
}

export function parseGoogleCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = readCatalogArrayField(payload, "models", "Google catalog response", {
    allowOmittedWhenKeysIn: ["nextPageToken"],
  });

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const methods = record.supportedGenerationMethods;
    if (!Array.isArray(methods)) {
      continue;
    }

    const baseModelId = readNonEmptyString(record.baseModelId);
    const name = readNonEmptyString(record.name)?.replace(/^models\//u, "");
    // Preserve an exact generation ID even when baseModelId points at a shared chat family.
    const media =
      (name ? googleMediaProfile(name) : undefined) ??
      (baseModelId ? googleMediaProfile(baseModelId) : undefined);
    const id = media?.name ?? baseModelId ?? name;
    if (!id || seen.has(id) || unsupportedOutput(name ?? id) || unsupportedOutput(id)) continue;
    const isVideo = media?.capabilities.includes("videoGeneration");
    if (!methods.includes(isVideo ? "predictLongRunning" : "generateContent")) continue;
    const outputs = readStringArray(record.outputModalities, { lowercase: true });
    if (outputs && !outputs.includes(isVideo ? "video" : media ? "image" : "text")) continue;
    seen.add(id);

    const displayName = readNonEmptyString(record.displayName);
    const description = readNonEmptyString(record.description);
    const contextLength = readPositiveInteger(record.inputTokenLimit);
    const outputLimit = readPositiveInteger(record.outputTokenLimit);

    const known =
      media ?? describeGoogleChat(id, readStringArray(record.inputModalities, { lowercase: true }));
    const profile: ModelProfile = {
      ...(known ?? { name: id, capabilities: ["languageModel"] }),
      name: id,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(outputLimit !== undefined ? { outputLimit } : {}),
    };
    profiles.push(profile);
  }
  return profiles;
}

function createGoogleInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readGoogleProviderConfig(ctx.config);

  const requireApiKey = () => requireCredential(ctx, "apiKey", "Google API key is not configured.");

  const preset = createChatCompletionsPreset(ctx, {
    name: "google-compat",
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
    createModel: ({ modelName, apiKey, fetch }) => {
      const client = createGoogle({
        baseURL: parsed.baseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        fetch,
      });
      // @ai-sdk/google@4.0.124 bundles a newer @ai-sdk/provider LanguageModelV4 finishReason union ("interrupted") than ai@7.0.137.
      return client.chat(modelName) as unknown as LanguageModel;
    },
    buildProviderOptions: (request) => {
      const effectiveEffort =
        request.knobs.effort !== undefined
          ? request.knobs.effort
          : request.knobs.thinking === false
            ? resolveLowestAllowedGeminiEffort(request.model.name, request.model.profile)
            : undefined;
      const thinkingConfig = buildGeminiThinkingConfigForEffort(
        request.model.name,
        effectiveEffort,
      );
      const serviceTier = resolveGoogleServiceTier(request.knobs.serviceTier);

      const googleOpts: Record<string, unknown> = {};
      if (thinkingConfig !== undefined) {
        googleOpts.thinkingConfig = thinkingConfig;
      }
      if (serviceTier !== undefined) {
        googleOpts.serviceTier = serviceTier;
      }
      if (Object.keys(googleOpts).length === 0) {
        return undefined;
      }
      return {
        google: googleOpts,
      };
    },
  });

  async function fetchModelsPage(
    signal: AbortSignal,
    options: { pageSize?: number; pageToken?: string } = {},
  ): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: (input, init) => ctx.fetch(input, { ...init, redirect: "error" }),
      url: googleNativeModelsListUrl(parsed.baseUrl, options),
      headers: { "x-goog-api-key": apiKey },
      signal,
      label: "Google models request",
    });
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
    modelCapabilities: {
      imageGeneration: bindImageGeneration(
        createGeminiImageGeneration(ctx, parsed.baseUrl, requireApiKey),
      ),
      videoGeneration: bindVideoGeneration(
        createVeoVideoGeneration(ctx, parsed.baseUrl, requireApiKey),
      ),
    },
    catalog: {
      async list(signal) {
        const byId = new Map<string, ModelProfile>();
        const seenTokens = new Set<string>();
        let pageToken: string | undefined;

        do {
          const payload = await fetchModelsPage(signal, {
            pageSize: 1000,
            ...(pageToken !== undefined ? { pageToken } : {}),
          });
          for (const profile of parseGoogleCatalogPayload(payload)) {
            if (!byId.has(profile.name)) {
              byId.set(profile.name, profile);
            }
          }

          const nextToken = readNonEmptyString(asRecord(payload)?.nextPageToken);
          if (nextToken) {
            if (seenTokens.has(nextToken)) {
              throw new ProviderContractError({
                kind: "server",
                retryable: false,
                message: "Google model listing pagination token is repeated.",
              });
            }
            seenTokens.add(nextToken);
          }
          pageToken = nextToken;
        } while (pageToken);

        return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
      },
    },
    describeModel(name: string) {
      return unsupportedOutput(name)
        ? undefined
        : (googleMediaProfile(name) ?? describeGoogleChat(name));
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      await fetchModelsPage(signal, { pageSize: 1 });
    },
  };
}

export const googleProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createGoogleInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [GOOGLE_PROVIDER_ID]: googleProvider,
    },
  };
}
