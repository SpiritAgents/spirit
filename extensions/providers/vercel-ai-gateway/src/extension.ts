import { createGateway } from "@ai-sdk/gateway";
import type { LanguageModel, ToolSet } from "ai";

import {
  classifyHttpStatus,
  ProviderContractError,
  type JsonObject,
  type ModelCapability,
  type ModelPricingProfile,
  type ModelProfile,
  type ModelServiceTierProfile,
  type ModelVideoDurationPricing,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
  type ProviderTurnRequest,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import {
  createVercelGatewayImageCapability,
  createVercelGatewayVideoCapability,
  resolveGatewaySdkBaseUrl,
} from "./media.js";
import { DEFAULT_VERCEL_GATEWAY_BASE_URL, migrateLegacyVercelGatewayConfig } from "./migrate.js";

export const VERCEL_AI_GATEWAY_PROVIDER_ID = "vercel-ai-gateway";

const SKIPPED_GATEWAY_MODEL_TYPES = new Set(["embedding", "reranking"]);
const ANTHROPIC_EFFORT_TOKENS = new Set(["low", "medium", "high", "xhigh", "max"]);
const XAI_EFFORT_TOKENS = new Set(["none", "low", "medium", "high"]);

export interface VercelGatewayProviderConfig {
  baseUrl: string;
  perplexitySearchEnabled: boolean;
}

export function readVercelGatewayProviderConfig(config: JsonObject): VercelGatewayProviderConfig {
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (rawBaseUrl || DEFAULT_VERCEL_GATEWAY_BASE_URL).replace(/\/+$/u, "");
  const perplexitySearchEnabled =
    typeof config.perplexitySearchEnabled === "boolean" ? config.perplexitySearchEnabled : true;
  return { baseUrl, perplexitySearchEnabled };
}

function gatewayUpstreamRouteSlug(model: string): string | undefined {
  const normalized = model.trim();
  const slashIndex = normalized.indexOf("/");
  if (slashIndex <= 0) {
    return undefined;
  }
  return normalized.slice(0, slashIndex).toLowerCase();
}

function buildGeminiThinkingConfig(
  model: string,
  effort: string | undefined,
): Record<string, unknown> | undefined {
  if (!effort) return undefined;
  const bare = model.trim().toLowerCase().split("/").at(-1) ?? "";
  const match = /^gemini-(\d+)/u.exec(bare);
  const major = match ? Number(match[1]) : undefined;
  if (major !== undefined && major >= 3) {
    if (effort === "minimal") return { thinkingLevel: "minimal" };
    if (effort === "low" || effort === "medium" || effort === "high" || effort === "xhigh") {
      return { thinkingLevel: effort, includeThoughts: true };
    }
    return undefined;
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

export function buildVercelGatewayProviderOptions(
  request: ProviderTurnRequest,
): Record<string, Record<string, unknown>> | undefined {
  const result: Record<string, Record<string, unknown>> = {};
  const slug = gatewayUpstreamRouteSlug(request.model.name);
  const effort = request.purpose === "code-completion" ? "none" : request.knobs.effort;
  const cacheKey =
    request.purpose === "code-completion" ? undefined : request.promptCacheKey?.trim() || undefined;

  switch (slug) {
    case "anthropic": {
      const anthropic: Record<string, unknown> = { toolStreaming: true };
      if (request.purpose === "code-completion" || request.knobs.thinking === false) {
        anthropic.thinking = { type: "disabled" };
      } else if (request.knobs.thinking === true) {
        anthropic.thinking = { type: "enabled", budgetTokens: 10_000 };
      }
      if (effort !== undefined && ANTHROPIC_EFFORT_TOKENS.has(effort)) {
        anthropic.effort = effort;
      }
      result.anthropic = anthropic;
      break;
    }
    case "google": {
      const thinkingConfig = buildGeminiThinkingConfig(request.model.name, effort);
      if (thinkingConfig) {
        result.google = { thinkingConfig };
      }
      break;
    }
    case "deepseek": {
      if (effort !== undefined) {
        result.deepseek = { reasoningEffort: effort };
      }
      break;
    }
    case "xai": {
      const xai: Record<string, unknown> = {
        ...(effort !== undefined && XAI_EFFORT_TOKENS.has(effort)
          ? { reasoningEffort: effort }
          : {}),
        ...(cacheKey ? { promptCacheKey: cacheKey } : {}),
      };
      if (Object.keys(xai).length > 0) {
        result.xai = xai;
      }
      break;
    }
    default: {
      const openai: Record<string, unknown> = {
        ...(effort !== undefined ? { reasoningEffort: effort } : {}),
        ...(request.purpose !== "code-completion" ? { reasoningSummary: "auto" } : {}),
        ...(cacheKey ? { promptCacheKey: cacheKey } : {}),
      };
      if (Object.keys(openai).length > 0) {
        result.openai = openai;
      }
      break;
    }
  }

  if (request.knobs.serviceTier && request.knobs.serviceTier !== "default") {
    if (request.knobs.serviceTier === "ultrafast") {
      result.openai = { ...result.openai, serviceTier: "ultrafast" };
    } else {
      result.gateway = { ...result.gateway, serviceTier: request.knobs.serviceTier };
    }
  }

  return Object.keys(result).length > 0 ? result : undefined;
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

function normalizeUpstreamIdentity(
  ownedBy: string | undefined,
  modelId: string,
): "openai" | "google" | "xai" | "anthropic" | undefined {
  const candidate = (ownedBy ?? gatewayUpstreamRouteSlug(modelId) ?? "").trim().toLowerCase();
  if (candidate === "openai") return "openai";
  if (candidate === "google") return "google";
  if (candidate === "xai" || candidate === "x-ai" || candidate === "spacexsi") return "xai";
  if (candidate === "anthropic") return "anthropic";
  return undefined;
}

function gatewayServiceTiersForModel(
  ownedBy: string | undefined,
  modelId: string,
  knownTiers: readonly ModelServiceTierProfile[] | undefined,
): ModelServiceTierProfile[] | undefined {
  const upstream = normalizeUpstreamIdentity(ownedBy, modelId);
  switch (upstream) {
    case "openai":
      return knownTiers && knownTiers.length > 0
        ? [...knownTiers]
        : [{ id: "default" }, { id: "flex" }, { id: "fast" }];
    case "google":
      return [{ id: "default" }, { id: "flex" }, { id: "priority" }];
    case "xai":
      return [{ id: "default" }, { id: "priority" }];
    default:
      return undefined;
  }
}

function readVercelGatewayVideoDurationPricing(
  pricing: Record<string, unknown>,
): ModelVideoDurationPricing[] | undefined {
  const raw = pricing.video_duration_pricing;
  if (!Array.isArray(raw) || raw.length === 0) {
    return undefined;
  }
  const entries: ModelVideoDurationPricing[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const entry = item as Record<string, unknown>;
    const resolution = readOptionalTrimmedString(entry.resolution);
    const costPerSecondUsd = readOptionalTrimmedString(entry.cost_per_second);
    if (!resolution || !costPerSecondUsd) {
      continue;
    }
    entries.push({
      resolution,
      costPerSecondUsd,
      ...(entry.audio === true ? { audio: true } : {}),
    });
  }
  return entries.length > 0 ? entries : undefined;
}

function readVercelGatewayPricing(
  record: Record<string, unknown>,
): ModelPricingProfile | undefined {
  const raw = record.pricing;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const pricing = raw as Record<string, unknown>;
  const inputPerTokenUsd = readOptionalTrimmedString(pricing.input);
  const outputPerTokenUsd = readOptionalTrimmedString(pricing.output);
  const cachedInputPerTokenUsd = readOptionalTrimmedString(pricing.input_cache_read);
  const imagePerUnitUsd = readOptionalTrimmedString(pricing.image);
  const requestPerCallUsd = readOptionalTrimmedString(pricing.request);
  const videoDurationPricing = readVercelGatewayVideoDurationPricing(pricing);
  if (
    !inputPerTokenUsd &&
    !outputPerTokenUsd &&
    !cachedInputPerTokenUsd &&
    !imagePerUnitUsd &&
    !requestPerCallUsd &&
    !videoDurationPricing
  ) {
    return undefined;
  }
  return {
    ...(inputPerTokenUsd ? { inputPerTokenUsd } : {}),
    ...(outputPerTokenUsd ? { outputPerTokenUsd } : {}),
    ...(cachedInputPerTokenUsd ? { cachedInputPerTokenUsd } : {}),
    ...(imagePerUnitUsd ? { imagePerUnitUsd } : {}),
    ...(requestPerCallUsd ? { requestPerCallUsd } : {}),
    ...(videoDurationPricing ? { videoDurationPricing } : {}),
  };
}

export function parseVercelGatewayCatalogPayload(payload: unknown): ModelProfile[] {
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
    const record = item as Record<string, unknown>;
    const id = readOptionalTrimmedString(record.id);
    if (!id || seen.has(id)) {
      continue;
    }
    const type = readOptionalTrimmedString(record.type)?.toLowerCase();
    if (type && SKIPPED_GATEWAY_MODEL_TYPES.has(type)) {
      continue;
    }
    seen.add(id);

    const displayName = readOptionalTrimmedString(record.name);
    const description = readOptionalTrimmedString(record.description);
    const ownedBy = readOptionalTrimmedString(record.owned_by);
    const contextLength = readPositiveInteger(record, "context_window");
    const pricing = readVercelGatewayPricing(record);
    const tags = Array.isArray(record.tags)
      ? record.tags
          .filter((t): t is string => typeof t === "string")
          .map((t) => t.trim().toLowerCase())
      : [];

    const capabilities: ModelCapability[] = [];
    if (type === "image") {
      capabilities.push("imageGeneration");
    } else if (type === "video") {
      capabilities.push("videoGeneration");
    } else {
      capabilities.push("languageModel");
      if (tags.includes("vision")) {
        capabilities.push("image");
      }
    }

    const known = describeModelFromKnowledge(id, capabilities);
    const isMediaOnly = type === "image" || type === "video";
    const mergedCapabilities =
      isMediaOnly || !known
        ? capabilities
        : [...new Set<ModelCapability>([...known.capabilities, ...capabilities])];

    const serviceTiers = isMediaOnly
      ? undefined
      : gatewayServiceTiersForModel(ownedBy, id, known?.serviceTiers);

    const profile: ModelProfile = {
      ...(known && !isMediaOnly ? known : { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(pricing !== undefined ? { pricing } : {}),
      ...(serviceTiers !== undefined ? { serviceTiers } : {}),
    };
    if (!isMediaOnly && serviceTiers === undefined) {
      delete profile.serviceTiers;
    }
    profiles.push(profile);
  }
  return profiles;
}

function createVercelGatewayInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readVercelGatewayProviderConfig(ctx.config);
  const sdkBaseUrl = resolveGatewaySdkBaseUrl(parsed.baseUrl);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Vercel AI Gateway API key is not configured.",
      });
    }
    return key;
  };

  const toolClient = createGateway({
    apiKey: "placeholder",
    ...(sdkBaseUrl !== undefined ? { baseURL: sdkBaseUrl } : {}),
    fetch: ctx.fetch,
  });

  const responses = createResponsesPreset(ctx, {
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
    storedState: false,
    reasoningSummary: "auto",
    createModel: ({ modelName, apiKey, fetch }) => {
      const client = createGateway({
        ...(apiKey !== undefined ? { apiKey } : {}),
        ...(sdkBaseUrl !== undefined ? { baseURL: sdkBaseUrl } : {}),
        fetch,
      });
      return client.languageModel(modelName) as unknown as LanguageModel;
    },
    buildProviderOptions: buildVercelGatewayProviderOptions,
    buildExtraTools: (request): ToolSet | undefined => {
      if (!parsed.perplexitySearchEnabled || request.purpose !== "agent") {
        return undefined;
      }
      return {
        web_search: toolClient.tools.perplexitySearch(),
      };
    },
    isProviderBuiltinToolName: (name) =>
      name === "web_search" || name === "perplexity_search" || name === "gateway.perplexity_search",
    providerBuiltinToolLabel: () => "Perplexity Search",
  });

  const imageGeneration = createVercelGatewayImageCapability(ctx, {
    baseUrl: parsed.baseUrl,
    requireApiKey,
  });

  const videoGeneration = createVercelGatewayVideoCapability(ctx, {
    baseUrl: parsed.baseUrl,
    requireApiKey,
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
          message: `Failed to reach Vercel AI Gateway models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message:
          body.trim() || `Vercel AI Gateway models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: responses.chat,
    jsonSchema: responses.jsonSchema,
    imageGeneration,
    videoGeneration,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseVercelGatewayCatalogPayload(payload);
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

export const vercelAiGatewayProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createVercelGatewayInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyVercelGatewayConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [VERCEL_AI_GATEWAY_PROVIDER_ID]: vercelAiGatewayProvider,
    },
  };
}
