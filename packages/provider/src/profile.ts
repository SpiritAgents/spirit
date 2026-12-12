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

/** Non-default concrete effort values that can be transmitted on a provider request. */
export type ConcreteEffortToken = Exclude<EffortToken, "default">;

const EFFORT_TOKEN_SET: ReadonlySet<string> = new Set(EFFORT_TOKENS);

export function normalizeEffortToken(value: unknown): EffortToken | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  return EFFORT_TOKEN_SET.has(normalized) ? (normalized as EffortToken) : undefined;
}

/** Objective model capability tags understood by Spirit hosts. */
export const MODEL_CAPABILITIES = [
  "languageModel",
  "image",
  "audio",
  "video",
  "imageGeneration",
  "videoGeneration",
] as const;

export type ModelCapability = (typeof MODEL_CAPABILITIES)[number];

const MODEL_CAPABILITY_SET: ReadonlySet<string> = new Set(MODEL_CAPABILITIES);

export function isModelCapability(value: unknown): value is ModelCapability {
  return typeof value === "string" && MODEL_CAPABILITY_SET.has(value);
}

/** Thinking control metadata declared in a model profile. */
export type ModelThinkingProfile =
  | {
      switchable: true;
      defaultState?: "on" | "off";
      blockedEfforts?: EffortToken[];
    }
  | {
      always: true;
    };

/** Service tier entry declared in a model profile (wire mapping stays private to the extension). */
export interface ModelServiceTierProfile {
  id: string;
  /** Optional provider-declared display name (e.g. `"Fast"` for wire id `"priority"`). */
  displayName?: string;
  /** Optional provider-declared description shown as hover help in model pickers. */
  description?: string;
  /** Inclusive maximum request input tokens for which this tier is available. */
  maxInputTokens?: number;
}

/** Effort metadata declared in a model profile. */
export interface ModelEffortProfile {
  values: EffortToken[];
  /** Display hint only; `"default"` or omitted never sends an effort value automatically. */
  default?: EffortToken;
}

/** Per-resolution video duration pricing entry (display-only). */
export interface ModelVideoDurationPricing {
  resolution: string;
  audio?: boolean;
  costPerSecondUsd?: string;
}

/** Example media pricing note (display-only). */
export interface ModelExamplePricing {
  priceUsd?: string;
  description?: string;
}

/** Normalized display-only pricing metadata; Spirit does not meter or bill. */
export interface ModelPricingProfile {
  inputPerTokenUsd?: string;
  outputPerTokenUsd?: string;
  cachedInputPerTokenUsd?: string;
  imagePerUnitUsd?: string;
  requestPerCallUsd?: string;
  additionalPricing?: Record<string, string>;
  imagePerMegapixelUsd?: string;
  imageExamplePricing?: ModelExamplePricing;
  videoExamplePricing?: ModelExamplePricing;
  videoDurationPricing?: ModelVideoDurationPricing[];
}

/** Objective model capabilities and host-visible semantics produced by an extension. */
export interface ModelProfile {
  name: string;
  displayName?: string;
  description?: string;
  capabilities: ModelCapability[];
  contextLength?: number;
  outputLimit?: number;
  effort?: ModelEffortProfile;
  thinking?: ModelThinkingProfile;
  serviceTiers?: ModelServiceTierProfile[];
  modes?: string[];
  applyPatch?: boolean;
  dataPolicy?: "standard" | "contributor";
  audioInputSupport?: "partial";
  /** Display-only pricing metadata; Spirit does not meter or bill. */
  pricing?: ModelPricingProfile;
}

/** Partial user-declared profile override stored on `manualModels[].profile` or `modelPreferences[name].profile`. */
export type ModelProfileOverride = Partial<Omit<ModelProfile, "name">>;

/** Source from which a resolved model profile was obtained. */
export type ModelProfileSource = "user" | "catalog" | "described" | "unknown";

/** Resolved model profile returned by the Provider Registry to runtimes and pickers. */
export interface ResolvedModelProfile extends ModelProfile {
  source: Exclude<ModelProfileSource, "unknown">;
}

/** User-selected semantic knob preferences persisted in `config.json`. */
export interface ModelKnobSelection {
  effort?: EffortToken;
  thinkingEnabled?: boolean;
  serviceTier?: string;
  mode?: string;
}

/** Host-resolved effective knob values transmitted on a single provider turn request. */
export interface EffectiveModelKnobs {
  effort?: ConcreteEffortToken;
  thinking?: boolean;
  serviceTier?: string;
  mode?: string;
}

export type KnobValidationField = "effort" | "thinkingEnabled" | "serviceTier" | "mode";

/** Thrown when a stored knob selection violates the resolved model profile (fail-fast, never mutates config). */
export class ModelKnobValidationError extends Error {
  readonly field: KnobValidationField;
  readonly value: unknown;
  readonly allowedValues?: readonly string[];

  constructor(
    field: KnobValidationField,
    value: unknown,
    message: string,
    allowedValues?: readonly string[],
  ) {
    super(message);
    this.name = "ModelKnobValidationError";
    this.field = field;
    this.value = value;
    if (allowedValues !== undefined) {
      this.allowedValues = allowedValues;
    }
  }
}

export function isServiceTierAvailableForInputTokens(
  tier: ModelServiceTierProfile,
  lastInputTokens: number | undefined,
): boolean {
  return (
    tier.maxInputTokens === undefined ||
    lastInputTokens === undefined ||
    lastInputTokens <= tier.maxInputTokens
  );
}

/**
 * Resolves effective semantic knobs for both UI pickers and turn execution from a single source of
 * truth. When `profile` is undefined (explicit "unknown capabilities" state), no knobs are sent.
 * Out-of-range user selections fail fast with `ModelKnobValidationError` without mutating config.
 */
export function resolveEffectiveKnobs(input: {
  profile: ResolvedModelProfile | ModelProfile | undefined;
  selection: ModelKnobSelection | undefined;
  lastInputTokens?: number;
}): EffectiveModelKnobs {
  const { profile, selection, lastInputTokens } = input;
  if (!profile) {
    return {};
  }
  const sel = selection ?? {};

  const effective: EffectiveModelKnobs = {};

  // 1. Effort
  if (sel.effort !== undefined && sel.effort !== "default") {
    const allowed = profile.effort?.values ?? [];
    if (allowed.length === 0 || !allowed.includes(sel.effort)) {
      throw new ModelKnobValidationError(
        "effort",
        sel.effort,
        `Selected effort "${sel.effort}" is not supported by model "${profile.name}". Select a valid option in the model picker.`,
        allowed,
      );
    }
    effective.effort = sel.effort;
  }

  // 2. Thinking
  if (profile.thinking) {
    if ("switchable" in profile.thinking && profile.thinking.switchable) {
      const blockedByEffort =
        effective.effort !== undefined &&
        profile.thinking.blockedEfforts?.includes(effective.effort) === true;
      if (blockedByEffort) {
        effective.thinking = true;
      } else if (sel.thinkingEnabled !== undefined) {
        effective.thinking = sel.thinkingEnabled;
      } else if (profile.thinking.defaultState !== undefined) {
        effective.thinking = profile.thinking.defaultState === "on";
      }
    } else if ("always" in profile.thinking && profile.thinking.always) {
      effective.thinking = true;
    }
  } else if (sel.thinkingEnabled !== undefined) {
    throw new ModelKnobValidationError(
      "thinkingEnabled",
      sel.thinkingEnabled,
      `Thinking toggle is not supported by model "${profile.name}". Update the selection in the model picker.`,
    );
  }

  // 3. Service Tier (conditional maxInputTokens resolution without mutating stored preference)
  if (sel.serviceTier !== undefined) {
    const tiers = profile.serviceTiers ?? [];
    const matched = tiers.find((entry) => entry.id === sel.serviceTier);
    if (!matched) {
      throw new ModelKnobValidationError(
        "serviceTier",
        sel.serviceTier,
        `Selected service tier "${sel.serviceTier}" is not supported by model "${profile.name}". Select a valid tier in the model picker.`,
        tiers.map((entry) => entry.id),
      );
    }
    if (isServiceTierAvailableForInputTokens(matched, lastInputTokens)) {
      effective.serviceTier = matched.id;
    } else {
      const defaultTier = tiers.find((entry) => entry.id === "default");
      if (defaultTier && isServiceTierAvailableForInputTokens(defaultTier, lastInputTokens)) {
        effective.serviceTier = defaultTier.id;
      }
    }
  }

  // 4. Mode
  if (sel.mode !== undefined) {
    const modes = profile.modes ?? [];
    if (modes.length === 0 || !modes.includes(sel.mode)) {
      throw new ModelKnobValidationError(
        "mode",
        sel.mode,
        `Selected mode "${sel.mode}" is not supported by model "${profile.name}". Select a valid mode in the model picker.`,
        modes,
      );
    }
    effective.mode = sel.mode;
  }

  return effective;
}

/** Merges a base model profile with user-declared field-level overrides. */
export function mergeModelProfileOverride(
  base: ModelProfile | undefined,
  modelName: string,
  override: ModelProfileOverride | undefined,
): ModelProfile | undefined {
  if (!base && !override) {
    return undefined;
  }
  const capabilities = override?.capabilities ?? base?.capabilities;
  if (!capabilities) {
    return undefined;
  }
  return {
    ...(base ?? { name: modelName, capabilities }),
    ...override,
    name: modelName,
    capabilities: [...capabilities],
  };
}
