/* Neutral structural types for the model picker family. Hosts pass their resolved model
 * profiles; no provider-specific wire shapes appear on this boundary. */

import type { ModelRef } from "@spiritagent/api/model-ref";

export type { ModelRef };

/** Canonical unified effort tokens (merges legacy reasoningEffort and output effort). */
export const EFFORT_TOKENS = [
  "default",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type EffortToken = (typeof EFFORT_TOKENS)[number];

export type ModelEffortSelection = EffortToken;

export type ModelServiceTier = string;

export type ModelCapability = string;

/** Neutral thinking control metadata declared in a model profile. */
export type ModelThinkingProfile =
  | {
      switchable: true;
      defaultState?: "on" | "off";
      blockedEfforts?: readonly EffortToken[];
    }
  | {
      always: true;
    };

/** Neutral service tier declaration (wire mapping stays private to the provider extension). */
export type ModelServiceTierProfile = {
  id: string;
  /** Optional provider-declared display name (e.g. `"Fast"` for wire id `"priority"`). */
  displayName?: string;
  /** Optional provider-declared description shown as hover help in model pickers. */
  description?: string;
  /** Inclusive maximum request input tokens for which this tier is available. */
  maxInputTokens?: number;
};

/** Neutral effort declaration in a model profile. */
export type ModelEffortProfile = {
  values: readonly EffortToken[];
  /** Display hint only; `"default"` or omitted never transmits an effort value automatically. */
  default?: EffortToken;
};

export type ModelProfileSource = "user" | "catalog" | "described" | "unknown";

export type ModelKnobValidationField = "effort" | "thinkingEnabled" | "serviceTier" | "mode";

export type ModelCatalogVideoDurationPricing = {
  resolution: string;
  audio?: boolean;
  costPerSecondUsd?: string;
};

export type ModelCatalogPricing = {
  inputPerTokenUsd?: string;
  outputPerTokenUsd?: string;
  cachedInputPerTokenUsd?: string;
  imagePerUnitUsd?: string;
  requestPerCallUsd?: string;
  additionalPricing?: Record<string, string>;
  imagePerMegapixelUsd?: string;
  imageExamplePricing?: { priceUsd?: string; description?: string };
  videoExamplePricing?: { priceUsd?: string; description?: string };
  videoDurationPricing?: ModelCatalogVideoDurationPricing[];
};

/** Neutral objective capabilities and host-visible semantics produced by a provider extension. */
export type ModelPickerProfile = {
  name?: string;
  displayName?: string;
  description?: string;
  capabilities?: readonly ModelCapability[];
  contextLength?: number;
  outputLimit?: number;
  effort?: ModelEffortProfile;
  thinking?: ModelThinkingProfile;
  serviceTiers?: readonly ModelServiceTierProfile[];
  modes?: readonly string[];
  applyPatch?: boolean;
  dataPolicy?: "standard" | "contributor";
  audioInputSupport?: "partial";
  pricing?: ModelCatalogPricing;
};

/** Catalog-listing entry subset the picker reads (display + neutral profile + detail fields). */
export type ModelCatalogEntry = {
  id: string;
  baseModelId?: string;
  displayName?: string;
  description?: string;
  pricing?: ModelCatalogPricing;
  capabilities?: readonly ModelCapability[];
  effort?: ModelEffortProfile;
  thinking?: ModelThinkingProfile;
  serviceTiers?: readonly ModelServiceTierProfile[];
  modes?: readonly string[];
  contextLength?: number;
  outputLimit?: number;
  maxCompletionTokens?: number;
  architecture?: {
    modality?: string;
    tokenizer?: string;
    instructType?: string;
  };
  quantization?: string;
  perRequestLimits?: {
    tokensPerMinute?: number;
    requestsPerMinute?: number;
    burstRatio?: number;
  };
  regions?: Array<{ countryCode?: string; name?: string }>;
  supportedFeatures?: string[];
  supportedSamplingParameters?: string[];
  inputModalities?: string[];
  outputModalities?: string[];
  reasoningField?: string;
  dataPolicy?: "standard" | "contributor";
  audioInputSupport?: "partial";
};

export type ModelCatalogHint = {
  providerId: string;
  apiBase?: string;
  modelIds: string[];
  modelCatalog?: ModelCatalogEntry[];
  fetchedAtUnixMs?: number;
};

/** Provider instance metadata the picker grouping reads. */
export type ProviderEntryMeta = {
  id: string;
  label?: string;
  displayName?: string;
  iconDataUrl?: string;
  iconMonochrome?: boolean;
  status?: "ready" | "unavailable";
};

/** Provider catalog row metadata (display name + icon + ordering). */
export type ProviderPickerCatalogRow = {
  id: string;
  label: string;
  featured?: boolean;
  iconDataUrl?: string;
  iconMonochrome?: boolean;
};

/** Model profile subset the picker reads; host snapshot and inspected instances satisfy this. */
export type ModelPickerModelProfile = {
  providerId: string;
  ref: ModelRef;
  name: string;
  displayName?: string;
  apiBase?: string;
  /** Resolved neutral profile (`undefined` when capabilities are explicitly unknown). */
  profile?: ModelPickerProfile;
  profileSource?: ModelProfileSource;
  delisted?: boolean;
  knobsError?: string;
  knobsErrorField?: ModelKnobValidationField;
  /** User-selected unified semantic knobs. */
  effort?: EffortToken;
  thinkingEnabled?: boolean;
  serviceTier?: string;
  mode?: string;
  /** Optional flat objective fields when not nested under `profile`. */
  capabilities?: readonly ModelCapability[];
  contextLength?: number;
  outputLimit?: number;
};
