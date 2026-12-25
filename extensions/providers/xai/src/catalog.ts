import {
  normalizeEffortToken,
  type EffortToken,
  type ModelCapability,
  type ModelEffortProfile,
  type ModelPricingProfile,
  type ModelImagePricingTier,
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

  const imageInputPerTokenUsd = readPositiveXaiTicksAsUsd(record.prompt_image_token_price);
  const longContextPricing = readLongContextPricing(record);
  const pricing: ModelPricingProfile = {
    ...(inputPerTokenUsd !== undefined ? { inputPerTokenUsd } : {}),
    ...(outputPerTokenUsd !== undefined ? { outputPerTokenUsd } : {}),
    ...(cachedInputPerTokenUsd !== undefined ? { cachedInputPerTokenUsd } : {}),
    ...(imageInputPerTokenUsd !== undefined ? { imageInputPerTokenUsd } : {}),
    ...(longContextPricing ? { longContextPricing } : {}),
  };
  return Object.keys(pricing).length > 0 ? pricing : undefined;
}

function readLongContextPricing(
  record: Record<string, unknown>,
): ModelPricingProfile["longContextPricing"] {
  // An explicit zero disables the tier. Keep published rates when no threshold is specified.
  const thresholdTokens = record.long_context_threshold;
  if (
    thresholdTokens !== undefined &&
    (typeof thresholdTokens !== "number" ||
      !Number.isSafeInteger(thresholdTokens) ||
      thresholdTokens <= 0)
  ) {
    return undefined;
  }
  const inputPerTokenUsd = readPositiveXaiTicksAsUsd(record.prompt_text_token_price_long_context);
  const outputPerTokenUsd = readPositiveXaiTicksAsUsd(
    record.completion_text_token_price_long_context,
  );
  const cachedInputPerTokenUsd = readPositiveXaiTicksAsUsd(
    record.cached_prompt_text_token_price_long_context,
  );
  if (!inputPerTokenUsd && !outputPerTokenUsd && !cachedInputPerTokenUsd) return undefined;
  return {
    ...(thresholdTokens !== undefined ? { thresholdTokens } : {}),
    ...(inputPerTokenUsd ? { inputPerTokenUsd } : {}),
    ...(outputPerTokenUsd ? { outputPerTokenUsd } : {}),
    ...(cachedInputPerTokenUsd ? { cachedInputPerTokenUsd } : {}),
  };
}

function compareImageTierEntry(a: ModelImagePricingTier, b: ModelImagePricingTier): number {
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
  const imagePricingTiers: ModelImagePricingTier[] = [];
  for (const item of rawTiers) {
    const tier = asRecord(item);
    if (!tier) {
      continue;
    }
    const priceUsd = readPositiveXaiTicksAsUsd(tier.price_per_image);
    if (priceUsd === undefined) {
      continue;
    }
    const quality = readNonEmptyString(tier.quality)?.toLowerCase();
    const resolution = readNonEmptyString(tier.resolution);
    if (!quality && !resolution) continue;
    imagePricingTiers.push({
      ...(quality ? { quality } : {}),
      ...(resolution ? { resolution } : {}),
      priceUsd,
    });
  }
  imagePricingTiers.sort(compareImageTierEntry);
  if (!imagePerUnitUsd && !imagePricingTiers.length) return undefined;
  return {
    ...(imagePerUnitUsd ? { imagePerUnitUsd } : {}),
    ...(imagePricingTiers.length ? { imagePricingTiers } : {}),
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
