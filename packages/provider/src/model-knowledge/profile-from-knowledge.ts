import type {
  EffortToken,
  ModelCapability,
  ModelProfile,
  ModelServiceTierProfile,
  ModelThinkingProfile,
} from "../profile.js";
import { lookupModelKnowledge } from "./records.js";
import type { ModelKnowledgeDeclaration, ModelKnowledgeServiceTiers } from "./types.js";

function readEffortTokens(tokens: readonly EffortToken[] | undefined): EffortToken[] | undefined {
  if (!tokens || tokens.length === 0) {
    return undefined;
  }
  const deduped: EffortToken[] = [];
  for (const token of tokens) {
    if (!deduped.includes(token)) {
      deduped.push(token);
    }
  }
  return deduped.length > 0 ? deduped : undefined;
}

function readServiceTiers(
  value: ModelKnowledgeServiceTiers | undefined,
): ModelServiceTierProfile[] | undefined {
  if (!value) {
    return undefined;
  }
  if (Array.isArray(value)) {
    const tiers = value
      .map((item) => item.trim())
      .filter((id) => id.length > 0)
      .map((id) => ({ id }));
    return tiers.length > 0 ? tiers : undefined;
  }
  const tiers: ModelServiceTierProfile[] = [];
  for (const [id, entry] of Object.entries(value)) {
    const trimmed = id.trim();
    if (!trimmed) continue;
    tiers.push(
      entry.maxInputTokens !== undefined
        ? { id: trimmed, maxInputTokens: entry.maxInputTokens }
        : { id: trimmed },
    );
  }
  return tiers.length > 0 ? tiers : undefined;
}

function readThinkingProfile(record: ModelKnowledgeDeclaration): ModelThinkingProfile | undefined {
  if (record.supportsThinkingSwitch === true) {
    const thinkingSwitch = record.thinkingSwitch;
    const defaultState = thinkingSwitch?.defaultState;
    const blockedEfforts = readEffortTokens(thinkingSwitch?.offBlockedEfforts);
    return {
      switchable: true,
      ...(defaultState !== undefined ? { defaultState } : {}),
      ...(blockedEfforts !== undefined ? { blockedEfforts } : {}),
    };
  }
  if (record.supportsThinkingType === "only") {
    return { always: true };
  }
  if (
    record.thinkingCapabilities?.supported === true &&
    record.thinkingCapabilities.types?.disabled === false
  ) {
    return { always: true };
  }
  return undefined;
}

/**
 * Projects a typed model-knowledge declaration into a neutral `ModelProfile`, stripping all
 * wire-specific fields (such as `thinkingSwitch.on/off` body patches, literal `serviceTiers` wire
 * payloads, and `effortSemantics`).
 */
export function modelProfileFromKnowledgeRecord(
  modelName: string,
  record: ModelKnowledgeDeclaration,
  fallbackCapabilities: readonly ModelCapability[] = ["languageModel"],
): ModelProfile {
  const capabilities: ModelCapability[] =
    record.capabilities && record.capabilities.length > 0
      ? [...record.capabilities]
      : [...fallbackCapabilities];

  const effortValues =
    readEffortTokens(record.supportedEfforts) ?? readEffortTokens(record.supportedReasoningEfforts);
  const defaultEffort = record.defaultEffort;

  const thinking = readThinkingProfile(record);
  const serviceTiers = readServiceTiers(record.serviceTiers);
  const modes =
    record.supportedReasoningModes && record.supportedReasoningModes.length > 0
      ? [...record.supportedReasoningModes]
      : undefined;

  const profile: ModelProfile = {
    name: modelName,
    capabilities,
  };

  if (record.displayName !== undefined && record.displayName.trim()) {
    profile.displayName = record.displayName.trim();
  }
  if (record.contextLength !== undefined && Number.isFinite(record.contextLength)) {
    profile.contextLength = record.contextLength;
  }
  if (record.outputLimit !== undefined && Number.isFinite(record.outputLimit)) {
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
  if (record.description !== undefined && record.description.trim()) {
    profile.description = record.description.trim();
  }
  if (record.pricing !== undefined) {
    profile.pricing = record.pricing;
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
