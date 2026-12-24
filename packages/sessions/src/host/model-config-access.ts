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
    // A removed instance leaves this thread unavailable. Falling back to the
    // foreground model would project and potentially send to a different provider.
    return { providerId: ref.providerId.trim(), name: ref.name.trim() };
  }
  return findModelRefByName(config, ref.name);
}
