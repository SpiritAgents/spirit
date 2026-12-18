import { createGoogle, type GoogleLanguageModelOptions } from "@ai-sdk/google";
import type { LanguageModel } from "ai";

import {
  ProviderContractError,
  type JsonObject,
  type ModelCapability,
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
  requireCredential,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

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
 * Selects the lowest thinking effort permitted for a Gemini model on `code-completion` /
 * thinking-off turns so models that reject `minimal` (Gemini 3+ Pro, 3.7/3.8 Flash, Gemini 4) or
 * `thinkingBudget: 0` (Gemini 2.5 Pro) never fail with HTTP 400.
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
    if (!Array.isArray(methods) || !methods.includes("generateContent")) {
      continue;
    }

    const baseModelId = readNonEmptyString(record.baseModelId);
    const name = readNonEmptyString(record.name);
    let id = baseModelId;
    if (!id && name) {
      id = name.startsWith("models/") ? name.slice("models/".length) : name;
    }
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const displayName = readNonEmptyString(record.displayName);
    const description = readNonEmptyString(record.description);
    const contextLength = readPositiveInteger(record.inputTokenLimit);
    const outputLimit = readPositiveInteger(record.outputTokenLimit);

    const fallbackCaps: ModelCapability[] = ["languageModel"];
    const known = describeModelFromKnowledge(id, fallbackCaps);
    const profile: ModelProfile = {
      ...(known ?? { name: id, capabilities: fallbackCaps }),
      name: id,
      capabilities: known ? [...known.capabilities] : fallbackCaps,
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
        request.purpose === "code-completion"
          ? resolveLowestAllowedGeminiEffort(request.model.name, request.model.profile)
          : request.knobs.effort !== undefined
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
      fetch: ctx.fetch,
      url: googleNativeModelsListUrl(parsed.baseUrl, options),
      headers: { "x-goog-api-key": apiKey },
      signal,
      label: "Google models request",
    });
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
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
      return describeModelFromKnowledge(name);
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
