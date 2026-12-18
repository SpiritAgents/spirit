import { createGateway } from "@ai-sdk/gateway";
import type { ToolSet } from "ai";

import type {
  JsonObject,
  ModelCapability,
  ModelPricingProfile,
  ModelProfile,
  ModelServiceTierProfile,
  ModelVideoDurationPricing,
  ProviderImplementation,
  ProviderInstance,
  ProviderInstanceContext,
  ProviderTurnRequest,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readBaseUrl,
  readBoolean,
  readCatalogArrayField,
  readNonEmptyString,
  readPositiveInteger,
  readStringArray,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { resolveMessagesThinkingOption } from "@spiritagent/provider/presets/messages";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import {
  createVercelGatewayImageCapability,
  createVercelGatewayVideoCapability,
  resolveGatewaySdkBaseUrl,
} from "./media.js";

export const VERCEL_AI_GATEWAY_PROVIDER_ID = "vercel-ai-gateway";
export const DEFAULT_VERCEL_GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh/v1";

const SKIPPED_GATEWAY_MODEL_TYPES = new Set(["embedding", "reranking"]);
const ANTHROPIC_EFFORT_TOKENS = new Set(["low", "medium", "high", "xhigh", "max"]);
const XAI_EFFORT_TOKENS = new Set(["none", "low", "medium", "high"]);

export interface VercelGatewayProviderConfig {
  baseUrl: string;
  perplexitySearchEnabled: boolean;
}

export function readVercelGatewayProviderConfig(config: JsonObject): VercelGatewayProviderConfig {
  const baseUrl = readBaseUrl(config, DEFAULT_VERCEL_GATEWAY_BASE_URL);
  const perplexitySearchEnabled = readBoolean(config.perplexitySearchEnabled) ?? true;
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
  if ((major !== undefined && major >= 3) || /^gemini-helium(?:$|[-_.])/u.test(bare)) {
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
      const thinking = resolveMessagesThinkingOption(request);
      if (thinking !== undefined) {
        anthropic.thinking = thinking;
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
    const entry = asRecord(item);
    if (!entry) {
      continue;
    }
    const resolution = readNonEmptyString(entry.resolution);
    const costPerSecondUsd = readNonEmptyString(entry.cost_per_second);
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
  const pricing = asRecord(record.pricing);
  if (!pricing) {
    return undefined;
  }
  const inputPerTokenUsd = readNonEmptyString(pricing.input);
  const outputPerTokenUsd = readNonEmptyString(pricing.output);
  const cachedInputPerTokenUsd = readNonEmptyString(pricing.input_cache_read);
  const imagePerUnitUsd = readNonEmptyString(pricing.image);
  const requestPerCallUsd = readNonEmptyString(pricing.request);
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
  const raw = readCatalogArrayField(payload, "data", "Vercel AI Gateway catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const id = readNonEmptyString(record.id);
    if (!id || seen.has(id)) {
      continue;
    }
    const type = readNonEmptyString(record.type)?.toLowerCase();
    if (type && SKIPPED_GATEWAY_MODEL_TYPES.has(type)) {
      continue;
    }
    seen.add(id);

    const displayName = readNonEmptyString(record.name);
    const description = readNonEmptyString(record.description);
    const ownedBy = readNonEmptyString(record.owned_by);
    const contextLength = readPositiveInteger(record.context_window);
    const pricing = readVercelGatewayPricing(record);
    const tags = readStringArray(record.tags, { lowercase: true }) ?? [];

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

function isPerplexitySearchToolName(name: string): boolean {
  return (
    name === "web_search" || name === "perplexity_search" || name === "gateway.perplexity_search"
  );
}

function createVercelGatewayInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readVercelGatewayProviderConfig(ctx.config);
  const sdkBaseUrl = resolveGatewaySdkBaseUrl(parsed.baseUrl);

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "Vercel AI Gateway API key is not configured.");

  const toolClient = createGateway({
    apiKey: "placeholder",
    ...(sdkBaseUrl !== undefined ? { baseURL: sdkBaseUrl } : {}),
    fetch: ctx.fetch,
  });

  const responses = createResponsesPreset(ctx, {
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
    storedState: false,
    skipDefaultOpenAiOptions: true,
    createModel: ({ modelName, apiKey, fetch }) => {
      const client = createGateway({
        ...(apiKey !== undefined ? { apiKey } : {}),
        ...(sdkBaseUrl !== undefined ? { baseURL: sdkBaseUrl } : {}),
        fetch,
      });
      return client.languageModel(modelName);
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
    providerBuiltinToolLabel: (name) =>
      isPerplexitySearchToolName(name) ? "Perplexity Search" : name,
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
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${parsed.baseUrl}/models`,
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal,
      label: "Vercel AI Gateway models request",
    });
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
};

export function activate() {
  return {
    providers: {
      [VERCEL_AI_GATEWAY_PROVIDER_ID]: vercelAiGatewayProvider,
    },
  };
}
