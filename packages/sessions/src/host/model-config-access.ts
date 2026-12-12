import {
  findProviderEntry,
  getProviderModelPreferences,
  type ModelRef,
  type ProviderEntry,
  type ProviderManualModelEntry,
  type ProviderModelPreferences,
} from "@spiritagent/config";

import type { ModelProfileSnapshot } from "@spiritagent/api/types";
import type { DesktopConfigFile } from "./storage.js";

export type ResolvedModelProfile = ModelProfileSnapshot;

/**
 * Projects explicit `manualModels[]` persisted in `config.json` into lightweight snapshots.
 * Catalog-discovered models live in the Daemon's `ProviderHostRegistry` and are not persisted in
 * `config.json`.
 */
export function flattenProviders(
  config: Pick<DesktopConfigFile, "providers">,
): ResolvedModelProfile[] {
  const resolved: ResolvedModelProfile[] = [];
  for (const provider of config.providers) {
    for (const manual of provider.manualModels ?? []) {
      const prefs = getProviderModelPreferences(provider, manual.name);
      const profile = resolveModelProfileFromParts(provider, manual.name, manual, prefs);
      if (profile) {
        resolved.push(profile);
      }
    }
  }
  return resolved;
}

/**
 * Snapshot projection of one model reference from `config.json` combining any sparse
 * `modelPreferences` and optional `manualModels` declaration. Objective catalog capabilities come
 * from the Daemon's `ProviderHostRegistry`.
 */
export function resolveModelProfileFromParts(
  provider: ProviderEntry,
  modelName: string,
  manual?: ProviderManualModelEntry,
  preferences?: ProviderModelPreferences,
): ResolvedModelProfile | null {
  const trimmedName = modelName.trim();
  if (!provider.id.trim() || !trimmedName) {
    return null;
  }
  const ref: ModelRef = { providerId: provider.id, name: trimmedName };
  const override = preferences?.profile ?? manual?.profile;
  const thinking = override?.thinking;
  return {
    ref,
    providerId: provider.id,
    name: trimmedName,
    ...(preferences?.effort !== undefined ? { effort: preferences.effort } : {}),
    ...(preferences?.thinkingEnabled !== undefined
      ? { thinkingEnabled: preferences.thinkingEnabled }
      : {}),
    ...(preferences?.serviceTier !== undefined ? { serviceTier: preferences.serviceTier } : {}),
    ...(preferences?.mode !== undefined ? { reasoningMode: preferences.mode } : {}),
    ...(override?.capabilities !== undefined ? { capabilities: [...override.capabilities] } : {}),
    ...(override?.contextLength !== undefined ? { contextLength: override.contextLength } : {}),
    ...(override?.outputLimit !== undefined ? { outputLimit: override.outputLimit } : {}),
    ...(override?.effort?.values !== undefined
      ? { supportedEfforts: [...override.effort.values] }
      : {}),
    ...(override?.effort?.default !== undefined ? { defaultEffort: override.effort.default } : {}),
    ...(thinking !== undefined ? { thinkingCapabilities: thinking } : {}),
    ...(thinking && "always" in thinking && thinking.always === true
      ? { supportsThinkingType: "only" as const }
      : {}),
    ...(thinking && "switchable" in thinking && thinking.switchable === true
      ? { supportsThinkingSwitch: true }
      : {}),
    ...(override?.serviceTiers !== undefined ? { serviceTiers: override.serviceTiers } : {}),
    ...(override?.modes !== undefined ? { supportedReasoningModes: [...override.modes] } : {}),
  };
}

export function resolveModelProfile(
  config: Pick<DesktopConfigFile, "providers">,
  ref: ModelRef | undefined,
): ResolvedModelProfile | null {
  if (!ref?.providerId?.trim() || !ref?.name?.trim()) {
    return null;
  }
  const provider = findProviderEntry(config.providers, ref.providerId);
  if (!provider) {
    return null;
  }
  const name = ref.name.trim();
  const manual = provider.manualModels?.find((entry) => entry.name === name);
  const preferences = getProviderModelPreferences(provider, name);
  return resolveModelProfileFromParts(provider, name, manual, preferences);
}

export function resolveActiveModelProfile(config: DesktopConfigFile): ResolvedModelProfile | null {
  return resolveModelProfile(config, config.activeModel);
}

export function modelSupportsImageGeneration(
  model: Pick<ModelProfileSnapshot, "capabilities">,
): boolean {
  return model.capabilities?.includes("imageGeneration") === true;
}

export function modelSupportsVideoGeneration(
  model: Pick<ModelProfileSnapshot, "capabilities">,
): boolean {
  return model.capabilities?.includes("videoGeneration") === true;
}

export function modelSupportsLanguageModel(
  model: Pick<ModelProfileSnapshot, "capabilities">,
): boolean {
  return model.capabilities === undefined || model.capabilities.includes("languageModel");
}

export function findModelRefByName(
  config: Pick<DesktopConfigFile, "providers">,
  name: string,
): ModelRef | undefined {
  const trimmed = name.trim();
  if (!trimmed) {
    return undefined;
  }
  for (const provider of config.providers) {
    const manual = provider.manualModels?.find((entry) => entry.name === trimmed);
    if (manual) {
      return { providerId: provider.id, name: manual.name };
    }
  }
  return undefined;
}

export function resolvePaneModelRef(
  config: Pick<DesktopConfigFile, "providers">,
  ref: ModelRef | undefined,
): ModelRef | undefined {
  if (!ref?.name?.trim()) {
    return undefined;
  }
  if (ref.providerId?.trim()) {
    const provider = findProviderEntry(config.providers, ref.providerId);
    return provider ? { providerId: provider.id, name: ref.name.trim() } : undefined;
  }
  return findModelRefByName(config, ref.name);
}

export function normalizeSlotModelRef(
  value: unknown,
  config: Pick<DesktopConfigFile, "providers">,
  predicate: (profile: ResolvedModelProfile) => boolean,
): ModelRef | undefined {
  const ref =
    typeof value === "object" && value !== null
      ? {
          providerId:
            typeof (value as ModelRef).providerId === "string"
              ? (value as ModelRef).providerId.trim()
              : "",
          name: typeof (value as ModelRef).name === "string" ? (value as ModelRef).name.trim() : "",
        }
      : undefined;
  if (!ref?.providerId || !ref?.name) {
    return undefined;
  }
  const profile = resolveModelProfile(config, ref);
  return profile && predicate(profile) ? ref : undefined;
}
