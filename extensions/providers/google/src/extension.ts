import { createGoogle, type GoogleLanguageModelOptions } from "@ai-sdk/google";
import type { LanguageModel } from "ai";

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
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (rawBaseUrl || DEFAULT_GOOGLE_BASE_URL)
    .replace(/\/+$/u, "")
    .replace(/\/openai$/iu, "");
  return { baseUrl };
}

export function isGoogleGeminiGenerativeLanguageApiBase(baseUrl: string): boolean {
  const trimmed = baseUrl.trim().replace(/\/+$/u, "");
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
  const normalized = baseUrl
    .trim()
    .replace(/\/+$/u, "")
    .replace(/\/openai$/iu, "");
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

export function parseGeminiMajorVersion(model: string): number | undefined {
  const normalized = model.trim().toLowerCase();
  const slashIndex = normalized.lastIndexOf("/");
  const bareId = slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
  const match = /^gemini-(\d+)/u.exec(bareId);
  if (!match) {
    return undefined;
  }
  const major = Number(match[1]);
  return Number.isInteger(major) ? major : undefined;
}

/**
 * Gemini thinking configuration: Gemini 3+ uses `thinkingLevel`, earlier generations use
 * `thinkingBudget`. `effort` passes through verbatim from host-resolved knobs.
 */
export function buildGeminiThinkingConfigForEffort(
  model: string,
  effort: string | undefined,
): GoogleLanguageModelOptions["thinkingConfig"] | undefined {
  if (effort === undefined) {
    return undefined;
  }

  const major = parseGeminiMajorVersion(model);
  if (major !== undefined && major >= 3) {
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

function readOptionalTrimmedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readPositiveInteger(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.floor(value);
}

export function parseGoogleCatalogPayload(payload: unknown): ModelProfile[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }
  const raw = (payload as { models?: unknown }).models;
  if (!Array.isArray(raw)) {
    return [];
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const record = item as Record<string, unknown>;
    const methods = record.supportedGenerationMethods;
    if (!Array.isArray(methods) || !methods.includes("generateContent")) {
      continue;
    }

    const baseModelId = readOptionalTrimmedString(record.baseModelId);
    const name = readOptionalTrimmedString(record.name);
    let id = baseModelId;
    if (!id && name) {
      id = name.startsWith("models/") ? name.slice("models/".length) : name;
    }
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const displayName = readOptionalTrimmedString(record.displayName);
    const description = readOptionalTrimmedString(record.description);
    const contextLength = readPositiveInteger(record, "inputTokenLimit");
    const outputLimit = readPositiveInteger(record, "outputTokenLimit");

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

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Google API key is not configured.",
      });
    }
    return key;
  };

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
      // @ai-sdk/google ships a newer minor @ai-sdk/provider finishReason union than root ai@7.0.137.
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
    const url = googleNativeModelsListUrl(parsed.baseUrl, options);

    let response: Response;
    try {
      response = await ctx.fetch(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "x-goog-api-key": apiKey,
        },
        signal,
      });
    } catch (error) {
      throw new ProviderContractError(
        {
          kind: signal.aborted ? "aborted" : "network",
          retryable: !signal.aborted,
          message: `Failed to reach Google models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `Google models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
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

          const nextToken =
            typeof payload === "object" && payload !== null && "nextPageToken" in payload
              ? readOptionalTrimmedString((payload as { nextPageToken?: unknown }).nextPageToken)
              : undefined;
          if (nextToken && seenTokens.has(nextToken)) {
            break;
          }
          if (nextToken) {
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
