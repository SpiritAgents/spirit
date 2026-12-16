import type {
  EffortToken,
  ModelCatalogEntry,
  ModelEffortSelection,
  ModelPickerModelProfile,
  ModelPickerProfile,
  ModelServiceTier,
  ModelServiceTierProfile,
} from "./types.js";

/** Picker controls derive exclusively from resolved neutral ModelProfile declarations. */
type DeclaredControlModel = Pick<
  ModelPickerModelProfile,
  | "profile"
  | "profileSource"
  | "effort"
  | "thinkingEnabled"
  | "serviceTier"
  | "mode"
  | "knobsError"
  | "knobsErrorField"
  | "capabilities"
  | "contextLength"
  | "outputLimit"
>;

type NeutralCatalogProfile =
  | Pick<
      ModelCatalogEntry,
      | "capabilities"
      | "effort"
      | "thinking"
      | "serviceTiers"
      | "modes"
      | "contextLength"
      | "outputLimit"
    >
  | undefined;

/**
 * Resolves the neutral ModelProfile for a model.
 * Returns `undefined` when capabilities are explicitly unknown — in that state, all knob controls
 * stay hidden and no knob values are transmitted.
 */
export function resolveNeutralModelProfile(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): ModelPickerProfile | undefined {
  if (model.profileSource === "unknown") {
    return undefined;
  }
  const base = model.profile;
  const capabilities = base?.capabilities ?? model.capabilities ?? catalogEntry?.capabilities;
  const effort = base?.effort ?? catalogEntry?.effort;
  const thinking = base?.thinking ?? catalogEntry?.thinking;
  const serviceTiers = base?.serviceTiers ?? catalogEntry?.serviceTiers;
  const modes = base?.modes ?? catalogEntry?.modes;
  const contextLength = base?.contextLength ?? model.contextLength ?? catalogEntry?.contextLength;
  const outputLimit = base?.outputLimit ?? model.outputLimit ?? catalogEntry?.outputLimit;

  if (
    base === undefined &&
    capabilities === undefined &&
    effort === undefined &&
    thinking === undefined &&
    serviceTiers === undefined &&
    modes === undefined &&
    contextLength === undefined &&
    outputLimit === undefined
  ) {
    return undefined;
  }

  return {
    ...base,
    ...(capabilities !== undefined ? { capabilities } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(thinking !== undefined ? { thinking } : {}),
    ...(serviceTiers !== undefined ? { serviceTiers } : {}),
    ...(modes !== undefined ? { modes } : {}),
    ...(contextLength !== undefined ? { contextLength } : {}),
    ...(outputLimit !== undefined ? { outputLimit } : {}),
  };
}

export function isModelProfileUnknown(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): boolean {
  return resolveNeutralModelProfile(model, catalogEntry) === undefined;
}

export type ModelEffortOption = { value: ModelEffortSelection; label: string };

const EFFORT_OPTION_LABELS: Record<EffortToken, string> = {
  default: "Default",
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

export function modelEffortOptionLabel(
  value: string,
  formatLabel?: (effort: EffortToken) => string,
): string {
  if (formatLabel && value in EFFORT_OPTION_LABELS) {
    return formatLabel(value as EffortToken);
  }
  return EFFORT_OPTION_LABELS[value as EffortToken] ?? value;
}

export function configuredModelEffort(
  model: DeclaredControlModel,
): ModelEffortSelection | undefined {
  return model.effort;
}

export function selectedModelEffort(model: DeclaredControlModel): ModelEffortSelection {
  return model.effort ?? "default";
}

/** Declared unified effort options for the picker, with the neutral Default row first. */
export function declaredEffortOptions(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
  formatLabel?: (effort: EffortToken) => string,
): ModelEffortOption[] {
  const profile = resolveNeutralModelProfile(model, catalogEntry);
  if (!profile) {
    return [];
  }
  const declared = (profile.effort?.values ?? []).filter((value) => value !== "default");
  if (declared.length === 0) {
    return [];
  }
  const seen = new Set<EffortToken>();
  const unique: EffortToken[] = [];
  for (const value of declared) {
    if (!seen.has(value)) {
      seen.add(value);
      unique.push(value);
    }
  }
  return [
    { value: "default", label: modelEffortOptionLabel("default", formatLabel) },
    ...unique.map((value) => ({ value, label: modelEffortOptionLabel(value, formatLabel) })),
  ];
}

export function isEffortOutOfRange(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): boolean {
  const profile = resolveNeutralModelProfile(model, catalogEntry);
  if (!profile) {
    return false;
  }
  if (model.knobsErrorField === "effort") {
    return true;
  }
  if (model.effort === undefined || model.effort === "default") {
    return false;
  }
  const allowed = profile.effort?.values ?? [];
  return allowed.length === 0 || !allowed.includes(model.effort);
}

export function showsEffortControl(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): boolean {
  if (isModelProfileUnknown(model, catalogEntry)) {
    return false;
  }
  return (
    declaredEffortOptions(model, catalogEntry).length > 1 || isEffortOutOfRange(model, catalogEntry)
  );
}

export function modelEffortTriggerLabel(
  model: DeclaredControlModel,
  selection?: ModelEffortSelection,
  catalogEntry?: NeutralCatalogProfile,
  formatLabel?: (effort: EffortToken) => string,
): string | undefined {
  if (!showsEffortControl(model, catalogEntry)) {
    return undefined;
  }
  const selected = selection ?? selectedModelEffort(model);
  return modelEffortOptionLabel(selected, formatLabel);
}

/** Thinking toggle shows only when the neutral profile declares `{ switchable: true }`; `{ always: true }` stays hidden. */
export function showsThinkingSwitchControl(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): boolean {
  const profile = resolveNeutralModelProfile(model, catalogEntry);
  if (!profile?.thinking) {
    return false;
  }
  return "switchable" in profile.thinking && profile.thinking.switchable === true;
}

export function isThinkingOutOfRange(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): boolean {
  const profile = resolveNeutralModelProfile(model, catalogEntry);
  if (!profile) {
    return false;
  }
  if (model.knobsErrorField === "thinkingEnabled") {
    return true;
  }
  return !profile.thinking && model.thinkingEnabled !== undefined;
}

export function effectiveThinkingEnabled(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): boolean {
  const profile = resolveNeutralModelProfile(model, catalogEntry);
  if (!profile?.thinking) {
    return false;
  }
  if ("always" in profile.thinking && profile.thinking.always) {
    return true;
  }
  if ("switchable" in profile.thinking && profile.thinking.switchable) {
    const effort =
      model.effort !== undefined && model.effort !== "default" ? model.effort : undefined;
    if (effort !== undefined && profile.thinking.blockedEfforts?.includes(effort) === true) {
      return true;
    }
    if (model.thinkingEnabled !== undefined) {
      return model.thinkingEnabled;
    }
    return (profile.thinking.defaultState ?? "on") === "on";
  }
  return false;
}

export function thinkingSwitchForcedOn(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): boolean {
  const profile = resolveNeutralModelProfile(model, catalogEntry);
  if (!profile?.thinking || !("switchable" in profile.thinking) || !profile.thinking.switchable) {
    return false;
  }
  const effort =
    model.effort !== undefined && model.effort !== "default" ? model.effort : undefined;
  const blockedByEffort =
    effort !== undefined && profile.thinking.blockedEfforts?.includes(effort) === true;
  if (!blockedByEffort) {
    return false;
  }
  const preferredOff =
    model.thinkingEnabled === false ||
    (model.thinkingEnabled === undefined && profile.thinking.defaultState === "off");
  return preferredOff && effectiveThinkingEnabled(model, catalogEntry);
}

/** Declared profile modes (generic replacement for reasoningMode). */
export function declaredModeOptions(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): string[] {
  const profile = resolveNeutralModelProfile(model, catalogEntry);
  if (!profile?.modes?.length) {
    return [];
  }
  return [...profile.modes];
}

export function isModeOutOfRange(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): boolean {
  const profile = resolveNeutralModelProfile(model, catalogEntry);
  if (!profile) {
    return false;
  }
  if (model.knobsErrorField === "mode") {
    return true;
  }
  if (model.mode === undefined) {
    return false;
  }
  const allowed = profile.modes ?? [];
  return allowed.length === 0 || !allowed.includes(model.mode);
}

export function showsModeControl(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): boolean {
  if (isModelProfileUnknown(model, catalogEntry)) {
    return false;
  }
  return (
    declaredModeOptions(model, catalogEntry).length > 1 || isModeOutOfRange(model, catalogEntry)
  );
}

export function selectedModelMode(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): string | undefined {
  if (model.mode !== undefined) {
    return model.mode;
  }
  return declaredModeOptions(model, catalogEntry)[0];
}

/** Neutral declared service tier entries (`ModelServiceTierProfile[]`). */
export function declaredServiceTierProfiles(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): ModelServiceTierProfile[] {
  const profile = resolveNeutralModelProfile(model, catalogEntry);
  if (!profile?.serviceTiers?.length) {
    return [];
  }
  return [...profile.serviceTiers];
}

export function declaredServiceTierProfileById(
  model: DeclaredControlModel,
  tierId: ModelServiceTier,
  catalogEntry?: NeutralCatalogProfile,
): ModelServiceTierProfile | undefined {
  return declaredServiceTierProfiles(model, catalogEntry).find((entry) => entry.id === tierId);
}

export function declaredServiceTierDisplayLabel(
  tier: ModelServiceTierProfile,
  serviceTierValueLabel: (tier: ModelServiceTier) => string,
): string {
  const displayName = tier.displayName?.trim();
  return displayName && displayName.length > 0 ? displayName : serviceTierValueLabel(tier.id);
}

export function declaredServiceTierOptions(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): ModelServiceTier[] {
  return declaredServiceTierProfiles(model, catalogEntry).map((entry) => entry.id);
}

export function isServiceTierOutOfRange(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): boolean {
  const profile = resolveNeutralModelProfile(model, catalogEntry);
  if (!profile) {
    return false;
  }
  if (model.knobsErrorField === "serviceTier") {
    return true;
  }
  if (model.serviceTier === undefined) {
    return false;
  }
  const options = declaredServiceTierOptions(model, catalogEntry);
  return options.length === 0 || !options.includes(model.serviceTier);
}

export type DeclaredServiceTierControlKind = "select" | "switch" | "none";

/**
 * Returns the single toggleable tier profile when the model exposes exactly one non-default
 * service tier (either standalone or paired with an explicit `"default"` entry).
 */
export function declaredServiceTierSwitchProfile(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): ModelServiceTierProfile | undefined {
  if (isModelProfileUnknown(model, catalogEntry)) {
    return undefined;
  }
  if (isServiceTierOutOfRange(model, catalogEntry)) {
    return undefined;
  }
  const tiers = declaredServiceTierProfiles(model, catalogEntry);
  const nonDefault = tiers.filter((entry) => entry.id !== "default");
  if (nonDefault.length === 1 && tiers.length <= 2) {
    return nonDefault[0];
  }
  return undefined;
}

/**
 * A single non-default tier (or Default-plus-one tier) renders as a switch named by that tier;
 * two or more non-default tiers (or an out-of-range stored tier) render as a dropdown.
 */
export function declaredServiceTierControlKind(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): DeclaredServiceTierControlKind {
  if (isModelProfileUnknown(model, catalogEntry)) {
    return "none";
  }
  if (declaredServiceTierSwitchProfile(model, catalogEntry) !== undefined) {
    return "switch";
  }
  const tiers = declaredServiceTierProfiles(model, catalogEntry);
  const nonDefault = tiers.filter((entry) => entry.id !== "default");
  if (nonDefault.length === 0) {
    return isServiceTierOutOfRange(model, catalogEntry) ? "select" : "none";
  }
  return "select";
}

export function showsServiceTierControl(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): boolean {
  return declaredServiceTierControlKind(model, catalogEntry) !== "none";
}

export function declaredServiceTierMaxInputTokens(
  model: DeclaredControlModel,
  tier: ModelServiceTier,
  catalogEntry?: NeutralCatalogProfile,
): number | undefined {
  return declaredServiceTierProfiles(model, catalogEntry).find((entry) => entry.id === tier)
    ?.maxInputTokens;
}

export function isDeclaredServiceTierAvailable(
  model: DeclaredControlModel,
  tier: ModelServiceTier,
  catalogEntry?: NeutralCatalogProfile,
  lastInputTokens?: number,
): boolean {
  const maxInputTokens = declaredServiceTierMaxInputTokens(model, tier, catalogEntry);
  return (
    maxInputTokens === undefined ||
    lastInputTokens === undefined ||
    lastInputTokens <= maxInputTokens
  );
}

/** Displayed effective tier: the declared preference, or `default` when a token limit excludes it. */
export function effectiveDeclaredServiceTier(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
  lastInputTokens?: number,
): ModelServiceTier | undefined {
  const tiers = declaredServiceTierProfiles(model, catalogEntry);
  if (tiers.length === 0) {
    return undefined;
  }
  const options = tiers.map((entry) => entry.id);
  const preferred =
    model.serviceTier !== undefined && options.includes(model.serviceTier)
      ? model.serviceTier
      : options.includes("default")
        ? "default"
        : undefined;
  if (preferred === undefined) {
    return undefined;
  }
  if (isDeclaredServiceTierAvailable(model, preferred, catalogEntry, lastInputTokens)) {
    return preferred;
  }
  if (
    options.includes("default") &&
    isDeclaredServiceTierAvailable(model, "default", catalogEntry, lastInputTokens)
  ) {
    return "default";
  }
  return undefined;
}

/** Tiers that get a gray trigger suffix on the picker button; `auto`/`default` add nothing. */
export function serviceTierTriggerSuffixTier(
  tier: ModelServiceTier | undefined,
): ModelServiceTier | undefined {
  if (!tier || tier === "auto" || tier === "default") {
    return undefined;
  }
  return tier;
}

/** True when any stored knob selection violates the model's resolved profile. */
export function hasOutOfRangeKnobSelection(
  model: DeclaredControlModel,
  catalogEntry?: NeutralCatalogProfile,
): boolean {
  if (isModelProfileUnknown(model, catalogEntry)) {
    return false;
  }
  return (
    isEffortOutOfRange(model, catalogEntry) ||
    isThinkingOutOfRange(model, catalogEntry) ||
    isModeOutOfRange(model, catalogEntry) ||
    isServiceTierOutOfRange(model, catalogEntry) ||
    Boolean(model.knobsError)
  );
}
