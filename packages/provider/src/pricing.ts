import type { ModelPricingProfile, ModelTokenPricing } from "./profile.js";
import { isJsonObject } from "./types.js";

const TOKEN_RATES = ["inputPerTokenUsd", "outputPerTokenUsd", "cachedInputPerTokenUsd"] as const;
const RATES = [
  ...TOKEN_RATES,
  "imageInputPerTokenUsd",
  "imagePerUnitUsd",
  "imagePerMegapixelUsd",
  "requestPerCallUsd",
  "pricePerMinuteUsd",
] as const;
const EXAMPLES = ["imageExamplePricing", "videoExamplePricing"] as const;
const PRICING_KEYS = [
  ...RATES,
  ...EXAMPLES,
  "longContextPricing",
  "imagePricingTiers",
  "videoDurationPricing",
];

/** Use the same strict pricing contract for persisted overrides and incoming model edits. */
export function parseModelPricingProfile(
  value: unknown,
  path: string,
  ValidationError: new (message: string) => Error,
): ModelPricingProfile {
  function record(raw: unknown, location: string, keys: readonly string[]) {
    if (!isJsonObject(raw)) throw new ValidationError(`${location} must be an object.`);
    for (const key of Object.keys(raw)) {
      if (!keys.includes(key)) throw new ValidationError(`Unknown key "${key}" in "${location}".`);
    }
    return raw;
  }

  function strings<K extends string>(
    raw: Record<string, unknown>,
    location: string,
    keys: readonly K[],
  ) {
    const result: Partial<Record<K, string>> = {};
    for (const key of keys) {
      const field = raw[key];
      if (field === undefined) continue;
      if (typeof field !== "string")
        throw new ValidationError(`${location}.${key} must be a string.`);
      result[key] = field;
    }
    return result;
  }

  const raw = record(value, path, PRICING_KEYS);
  const pricing: ModelPricingProfile = strings(raw, path, RATES);
  if (raw.longContextPricing !== undefined) {
    const location = `${path}.longContextPricing`;
    const tier = record(raw.longContextPricing, location, [...TOKEN_RATES, "thresholdTokens"]);
    const rates: ModelTokenPricing = strings(tier, location, TOKEN_RATES);
    const threshold = tier.thresholdTokens;
    if (
      threshold !== undefined &&
      (typeof threshold !== "number" || !Number.isSafeInteger(threshold) || threshold <= 0)
    ) {
      throw new ValidationError(`${location}.thresholdTokens must be a positive integer.`);
    }
    if (!Object.values(rates).some((rate) => rate?.trim())) {
      throw new ValidationError(`${location} must include a token price.`);
    }
    pricing.longContextPricing =
      threshold === undefined ? rates : { ...rates, thresholdTokens: threshold };
  }
  if (raw.imagePricingTiers !== undefined) {
    if (!Array.isArray(raw.imagePricingTiers))
      throw new ValidationError(`${path}.imagePricingTiers must be an array.`);
    pricing.imagePricingTiers = raw.imagePricingTiers.map((entry, index) => {
      const location = `${path}.imagePricingTiers[${index}]`;
      const keys = ["quality", "resolution", "priceUsd"] as const;
      const tier = strings(record(entry, location, keys), location, keys);
      if (!tier.quality?.trim() && !tier.resolution?.trim()) {
        throw new ValidationError(`${location} must specify a quality or resolution.`);
      }
      if (!tier.priceUsd?.trim()) throw new ValidationError(`${location}.priceUsd is required.`);
      return { ...tier, priceUsd: tier.priceUsd };
    });
  }
  for (const key of EXAMPLES) {
    if (raw[key] === undefined) continue;
    const location = `${path}.${key}`;
    const keys = ["priceUsd", "description"] as const;
    pricing[key] = strings(record(raw[key], location, keys), location, keys);
  }
  if (raw.videoDurationPricing !== undefined) {
    if (!Array.isArray(raw.videoDurationPricing))
      throw new ValidationError(`${path}.videoDurationPricing must be an array.`);
    pricing.videoDurationPricing = raw.videoDurationPricing.map((entry, index) => {
      const location = `${path}.videoDurationPricing[${index}]`;
      const tier = record(entry, location, ["resolution", "audio", "costPerSecondUsd"]);
      const fields = strings(tier, location, ["resolution", "costPerSecondUsd"]);
      if (!fields.resolution?.trim())
        throw new ValidationError(`${location}.resolution is required.`);
      const audio = tier.audio;
      if (audio !== undefined && typeof audio !== "boolean") {
        throw new ValidationError(`${location}.audio must be a boolean.`);
      }
      return {
        ...fields,
        resolution: fields.resolution,
        ...(audio !== undefined ? { audio } : {}),
      };
    });
  }
  return pricing;
}
