import type {
  EffortToken,
  ModelCapability,
  ModelPricingProfile,
  ModelProfile,
  ModelServiceTierProfile,
  ModelThinkingProfile,
} from "../profile.js";
import { isModelCapability, normalizeEffortToken } from "../profile.js";
import { lookupModelKnowledge } from "./records.js";

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value.filter((item): item is string => typeof item === "string" && item.length > 0);
  return items.length > 0 ? items : undefined;
}

function readEffortTokens(value: unknown): EffortToken[] | undefined {
  const strings = readStringArray(value);
  if (!strings) {
    return undefined;
  }
  const tokens: EffortToken[] = [];
  for (const raw of strings) {
    const token = normalizeEffortToken(raw);
    if (token && !tokens.includes(token)) {
      tokens.push(token);
    }
  }
  return tokens.length > 0 ? tokens : undefined;
}

function readServiceTiers(value: unknown): ModelServiceTierProfile[] | undefined {
  if (Array.isArray(value)) {
    const tiers = value
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((id) => ({ id }));
    return tiers.length > 0 ? tiers : undefined;
  }
  if (typeof value === "object" && value !== null) {
    const tiers: ModelServiceTierProfile[] = [];
    for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
      if (!id.trim()) continue;
      const maxInputTokens =
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as Record<string, unknown>).maxInputTokens === "number"
          ? ((entry as Record<string, unknown>).maxInputTokens as number)
          : undefined;
      tiers.push(maxInputTokens !== undefined ? { id, maxInputTokens } : { id });
    }
    return tiers.length > 0 ? tiers : undefined;
  }
  return undefined;
}

function readThinkingProfile(record: Record<string, unknown>): ModelThinkingProfile | undefined {
  const switchable = record.supportsThinkingSwitch === true;
  if (switchable) {
    const rawSwitch =
      typeof record.thinkingSwitch === "object" && record.thinkingSwitch !== null
        ? (record.thinkingSwitch as Record<string, unknown>)
        : undefined;
    const defaultState =
      rawSwitch?.defaultState === "on" || rawSwitch?.defaultState === "off"
        ? rawSwitch.defaultState
        : undefined;
    const blockedEfforts = readEffortTokens(rawSwitch?.offBlockedEfforts);
    return {
      switchable: true,
      ...(defaultState !== undefined ? { defaultState } : {}),
      ...(blockedEfforts !== undefined ? { blockedEfforts } : {}),
    };
  }
  if (record.supportsThinkingType === "only") {
    return { always: true };
  }
  const thinkingCapabilities =
    typeof record.thinkingCapabilities === "object" && record.thinkingCapabilities !== null
      ? (record.thinkingCapabilities as Record<string, unknown>)
      : undefined;
  const types =
    typeof thinkingCapabilities?.types === "object" && thinkingCapabilities.types !== null
      ? (thinkingCapabilities.types as Record<string, unknown>)
      : undefined;
  if (thinkingCapabilities?.supported === true && types?.disabled === false) {
    return { always: true };
  }
  return undefined;
}

/**
 * Projects a raw model-knowledge declaration into a neutral `ModelProfile`, stripping all
 * wire-specific fields (such as `thinkingSwitch.on/off` body patches, literal `serviceTiers` wire
 * payloads, and `effortSemantics`).
 */
export function modelProfileFromKnowledgeRecord(
  modelName: string,
  record: Record<string, unknown>,
  fallbackCapabilities: readonly ModelCapability[] = ["languageModel"],
): ModelProfile {
  const rawCaps = readStringArray(record.capabilities)?.filter(isModelCapability);
  const capabilities: ModelCapability[] =
    rawCaps && rawCaps.length > 0 ? rawCaps : [...fallbackCapabilities];

  const effortValues =
    readEffortTokens(record.supportedEfforts) ?? readEffortTokens(record.supportedReasoningEfforts);
  const defaultEffort = normalizeEffortToken(record.defaultEffort);

  const thinking = readThinkingProfile(record);
  const serviceTiers = readServiceTiers(record.serviceTiers);
  const modes = readStringArray(record.supportedReasoningModes);

  const profile: ModelProfile = {
    name: modelName,
    capabilities,
  };

  if (typeof record.displayName === "string" && record.displayName.trim()) {
    profile.displayName = record.displayName.trim();
  }
  if (typeof record.contextLength === "number" && Number.isFinite(record.contextLength)) {
    profile.contextLength = record.contextLength;
  }
  if (typeof record.outputLimit === "number" && Number.isFinite(record.outputLimit)) {
    profile.outputLimit = record.outputLimit;
  }
  if (effortValues && effortValues.length > 0) {
    profile.effort = {
      values: effortValues,
      ...(defaultEffort !== undefined ? { default: defaultEffort } : {}),
    };
  }
  if (thinking) {
    profile.thinking = thinking;
  }
  if (serviceTiers) {
    profile.serviceTiers = serviceTiers;
  }
  if (modes) {
    profile.modes = modes;
  }
  if (record.applyPatch === true) {
    profile.applyPatch = true;
  }
  if (typeof record.description === "string" && record.description.trim()) {
    profile.description = record.description.trim();
  }
  if (
    typeof record.pricing === "object" &&
    record.pricing !== null &&
    !Array.isArray(record.pricing)
  ) {
    profile.pricing = record.pricing as ModelPricingProfile;
  }

  return profile;
}

/** Looks up bundled model knowledge and returns a neutral `ModelProfile` when a record matches. */
export function describeModelFromKnowledge(
  modelName: string,
  fallbackCapabilities?: readonly ModelCapability[],
): ModelProfile | undefined {
  const record = lookupModelKnowledge(modelName);
  if (!record) {
    return undefined;
  }
  return modelProfileFromKnowledgeRecord(modelName, record, fallbackCapabilities);
}
