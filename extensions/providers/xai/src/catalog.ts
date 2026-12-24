import {
  normalizeEffortToken,
  type EffortToken,
  type ModelCapability,
  type ModelEffortProfile,
  type ModelPricingProfile,
  type ModelProfile,
} from "@spiritagent/provider";
import {
  asRecord,
  readCatalogArrayField,
  readFiniteNumber,
  readNonEmptyString,
  readNonNegativeNumber,
  readPositiveInteger,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";

/** SpaceXSI `/v1/models` integer prices are denominated in `1e-10 USD` ticks (`1e10` ticks = `$1`). */
const XAI_USD_TICK_SCALE = 1e10;
const XAI_TICKS_PER_MILLION_USD_SCALE = 1e4;

const XAI_VIDEO_MODEL_PATTERN = /(?:^|[-_/])video(?:$|[-_./])/iu;
const XAI_IMAGE_GENERATION_MODEL_PATTERN = /(?:^|[-_/])imagine-image(?:$|[-_./])/iu;
const UNSUPPORTED_OUTPUT =
  /(?:^|[-_/])(?:tts|stt|voice|speech|realtime|transcri(?:be|ption)|embed(?:ding)?s?|moderation)(?:$|[-_./])/iu;

const QUALITY_SORT_ORDER: Readonly<Record<string, number>> = {
  low: 0,
  medium: 1,
  high: 2,
};

type XaiCatalogModelKind = "language" | "image-generation" | "video-generation";

function readPositiveFiniteNumber(value: unknown): number | undefined {
  const num = readFiniteNumber(value);
  return num !== undefined && num > 0 ? num : undefined;
}

function formatUsdDecimal(value: number): string {
  if (value === 0) {
    return "0";
  }
  return value.toFixed(12).replace(/\.?0+$/u, "");
}

function readXaiTicksAsUsd(value: unknown): string | undefined {
  const ticks = readNonNegativeNumber(value);
  if (ticks === undefined) {
    return undefined;
  }
  return formatUsdDecimal(ticks / XAI_USD_TICK_SCALE);
}

function readPositiveXaiTicksAsUsd(value: unknown): string | undefined {
  const ticks = readPositiveFiniteNumber(value);
  if (ticks === undefined) {
    return undefined;
  }
  return formatUsdDecimal(ticks / XAI_USD_TICK_SCALE);
}

function formatUsdDisplay(amount: number): string {
  if (amount === 0) {
    return "$0";
  }
  const abs = Math.abs(amount);
  if (abs >= 0.01) {
    return `$${amount.toFixed(2)}`;
  }
  if (abs >= 0.0001) {
    return `$${amount.toFixed(4)}`;
  }
  return `$${amount.toExponential(2)}`;
}

function formatXaiTicksPerMillionLabel(ticks: number): string {
  return `${formatUsdDisplay(ticks / XAI_TICKS_PER_MILLION_USD_SCALE)} / M tokens`;
}

function formatCompactTokenThreshold(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1).replace(/\.0$/u, "")}M`;
  }
  if (tokens >= 1_000) {
    const thousands = tokens / 1_000;
    return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(1).replace(/\.0$/u, "")}K`;
  }
  return String(tokens);
}

function hasImageTierPricingEntries(value: unknown): boolean {
  if (!Array.isArray(value)) {
    return false;
  }
  return value.some((entry) => {
    const record = asRecord(entry);
    return record !== undefined && readPositiveFiniteNumber(record.price_per_image) !== undefined;
  });
}

export function isXaiImageGenerationModelName(modelName: string): boolean {
  return XAI_IMAGE_GENERATION_MODEL_PATTERN.test(modelName.trim());
}

export function isXaiVideoGenerationModelName(modelName: string): boolean {
  return XAI_VIDEO_MODEL_PATTERN.test(modelName.trim());
}

export function describeXaiModel(name: string): ModelProfile | undefined {
  if (UNSUPPORTED_OUTPUT.test(name)) return undefined;
  if (isXaiImageGenerationModelName(name) || isXaiVideoGenerationModelName(name))
    return parseXaiCatalogModelEntry({ id: name });
  return describeModelFromKnowledge(name);
}

function classifyXaiModelKind(id: string, record: Record<string, unknown>): XaiCatalogModelKind {
  // Generation endpoints can also charge for prompt tokens.
  if (/(?:^|[-_/])imagine-video(?:$|[-_./])/iu.test(id)) return "video-generation";
  if (isXaiImageGenerationModelName(id)) return "image-generation";
  const hasTextPricing =
    readPositiveFiniteNumber(record.prompt_text_token_price) !== undefined ||
    readPositiveFiniteNumber(record.completion_text_token_price) !== undefined;
  const hasImagePricing =
    readPositiveFiniteNumber(record.image_price) !== undefined ||
    hasImageTierPricingEntries(record.pricing);

  if (hasImagePricing && !hasTextPricing) {
    return "image-generation";
  }
  if (hasTextPricing) {
    return "language";
  }
  if (isXaiVideoGenerationModelName(id)) return "video-generation";
  return "language";
}

function readXaiEffort(record: Record<string, unknown>): ModelEffortProfile | undefined {
  const capabilities = asRecord(record.capabilities);
  if (!capabilities || !Array.isArray(capabilities.reasoning_effort)) {
    return undefined;
  }

  const values: EffortToken[] = [];
  const seen = new Set<EffortToken>();
  for (const candidate of capabilities.reasoning_effort) {
    const token = normalizeEffortToken(candidate);
    if (token && token !== "default" && !seen.has(token)) {
      seen.add(token);
      values.push(token);
    }
  }
  if (values.length === 0) {
    return undefined;
  }

  const defaultCandidate = normalizeEffortToken(capabilities.default_reasoning_effort);
  const defaultEffort =
    defaultCandidate && defaultCandidate !== "default" && values.includes(defaultCandidate)
      ? defaultCandidate
      : undefined;

  return {
    values,
    ...(defaultEffort !== undefined ? { default: defaultEffort } : {}),
  };
}

function readXaiLanguagePricing(record: Record<string, unknown>): ModelPricingProfile | undefined {
  const inputPerTokenUsd = readXaiTicksAsUsd(record.prompt_text_token_price);
  const outputPerTokenUsd = readXaiTicksAsUsd(record.completion_text_token_price);
  const cachedInputPerTokenUsd = readXaiTicksAsUsd(record.cached_prompt_text_token_price);

  const additionalPricing: Record<string, string> = {};
  const promptImageTicks = readPositiveFiniteNumber(record.prompt_image_token_price);
  if (promptImageTicks !== undefined) {
    additionalPricing.prompt_image_tokens = formatXaiTicksPerMillionLabel(promptImageTicks);
  }

  const rawLongContextThreshold = record.long_context_threshold;
  const longContextThreshold = readPositiveInteger(rawLongContextThreshold);
  const longContextDisabled =
    rawLongContextThreshold !== undefined && longContextThreshold === undefined;

  if (!longContextDisabled) {
    const thresholdSuffix =
      longContextThreshold !== undefined
        ? ` (>${formatCompactTokenThreshold(longContextThreshold)})`
        : "";

    const longInputTicks = readPositiveFiniteNumber(record.prompt_text_token_price_long_context);
    if (longInputTicks !== undefined) {
      additionalPricing.long_context_input = `${formatXaiTicksPerMillionLabel(longInputTicks)}${thresholdSuffix}`;
    }

    const longCachedInputTicks = readPositiveFiniteNumber(
      record.cached_prompt_text_token_price_long_context,
    );
    if (longCachedInputTicks !== undefined) {
      additionalPricing.long_context_cached_input = `${formatXaiTicksPerMillionLabel(longCachedInputTicks)}${thresholdSuffix}`;
    }

    const longOutputTicks = readPositiveFiniteNumber(
      record.completion_text_token_price_long_context,
    );
    if (longOutputTicks !== undefined) {
      additionalPricing.long_context_output = `${formatXaiTicksPerMillionLabel(longOutputTicks)}${thresholdSuffix}`;
    }
  }

  const hasAdditional = Object.keys(additionalPricing).length > 0;
  if (!inputPerTokenUsd && !outputPerTokenUsd && !cachedInputPerTokenUsd && !hasAdditional) {
    return undefined;
  }

  return {
    ...(inputPerTokenUsd !== undefined ? { inputPerTokenUsd } : {}),
    ...(outputPerTokenUsd !== undefined ? { outputPerTokenUsd } : {}),
    ...(cachedInputPerTokenUsd !== undefined ? { cachedInputPerTokenUsd } : {}),
    ...(hasAdditional ? { additionalPricing } : {}),
  };
}

function normalizePricingKeySegment(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
}

function compareImageTierEntry(
  a: { quality?: string; resolution?: string },
  b: { quality?: string; resolution?: string },
): number {
  const qa = a.quality ?? "";
  const qb = b.quality ?? "";
  const rankA = QUALITY_SORT_ORDER[qa] ?? Number.MAX_SAFE_INTEGER;
  const rankB = QUALITY_SORT_ORDER[qb] ?? Number.MAX_SAFE_INTEGER;
  if (rankA !== rankB) {
    return rankA - rankB;
  }
  const qCmp = qa.localeCompare(qb, "en");
  if (qCmp !== 0) {
    return qCmp;
  }
  const ra = a.resolution ?? "";
  const rb = b.resolution ?? "";
  const numA = Number.parseFloat(ra);
  const numB = Number.parseFloat(rb);
  if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) {
    return numA - numB;
  }
  return ra.localeCompare(rb, "en");
}

function readXaiImagePricing(record: Record<string, unknown>): ModelPricingProfile | undefined {
  const imagePerUnitUsd = readPositiveXaiTicksAsUsd(record.image_price);

  const rawTiers = Array.isArray(record.pricing) ? record.pricing : [];
  const parsedTiers: Array<{ quality?: string; resolution?: string; priceUsd: string }> = [];
  for (const item of rawTiers) {
    const tier = asRecord(item);
    if (!tier) {
      continue;
    }
    const priceUsd = readPositiveXaiTicksAsUsd(tier.price_per_image);
    if (priceUsd === undefined) {
      continue;
    }
    const rawQuality = readNonEmptyString(tier.quality);
    const rawResolution = readNonEmptyString(tier.resolution);
    const quality = rawQuality ? normalizePricingKeySegment(rawQuality) : undefined;
    const resolution = rawResolution ? normalizePricingKeySegment(rawResolution) : undefined;
    parsedTiers.push({
      ...(quality ? { quality } : {}),
      ...(resolution ? { resolution } : {}),
      priceUsd,
    });
  }
  parsedTiers.sort(compareImageTierEntry);

  const additionalPricing: Record<string, string> = {};
  for (const tier of parsedTiers) {
    const parts = ["image", tier.quality, tier.resolution].filter((part): part is string =>
      Boolean(part),
    );
    if (parts.length > 1) {
      additionalPricing[parts.join("_")] = tier.priceUsd;
    }
  }

  const hasAdditional = Object.keys(additionalPricing).length > 0;
  if (imagePerUnitUsd === undefined && !hasAdditional) {
    return undefined;
  }

  return {
    ...(imagePerUnitUsd !== undefined ? { imagePerUnitUsd } : {}),
    ...(hasAdditional ? { additionalPricing } : {}),
  };
}

export function parseXaiCatalogModelEntry(item: unknown): ModelProfile | undefined {
  const record = asRecord(item);
  if (!record) {
    return undefined;
  }
  const id = readNonEmptyString(record.id);
  if (!id || UNSUPPORTED_OUTPUT.test(id)) {
    return undefined;
  }

  const kind = classifyXaiModelKind(id, record);
  const contextLength = readPositiveInteger(record.context_length);

  if (kind !== "language") {
    const pricing = kind === "image-generation" ? readXaiImagePricing(record) : undefined;
    return {
      name: id,
      capabilities: ["image", kind === "image-generation" ? "imageGeneration" : "videoGeneration"],
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(pricing !== undefined ? { pricing } : {}),
    };
  }

  const capabilities: ModelCapability[] = ["languageModel"];
  if (readPositiveFiniteNumber(record.prompt_image_token_price) !== undefined) {
    capabilities.push("image");
  }

  const effort = readXaiEffort(record);
  const pricing = readXaiLanguagePricing(record);

  const known = describeModelFromKnowledge(id, capabilities);
  const mergedCapabilities = known
    ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
    : capabilities;

  return {
    ...(known ?? { name: id, capabilities: mergedCapabilities }),
    name: id,
    capabilities: mergedCapabilities,
    ...(contextLength !== undefined ? { contextLength } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(pricing !== undefined ? { pricing } : {}),
  };
}

/** Parses the supported models from SpaceXSI `GET /v1/models`, deduplicated by exact ID. */
export function parseXaiCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = readCatalogArrayField(payload, "data", "SpaceXSI catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const profile = parseXaiCatalogModelEntry(item);
    if (!profile || seen.has(profile.name)) {
      continue;
    }
    seen.add(profile.name);
    profiles.push(profile);
  }
  return profiles;
}
