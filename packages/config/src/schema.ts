import { readFileSync } from "node:fs";

import { configFilePath } from "./data-paths.js";
import {
  getProviderModelPreferences,
  validateExtensionProviderConfigShell,
  type ExtensionSpiritConfigFile,
  type ProviderInstanceConfigEntry,
  type ProviderManualModelEntry,
  type ProviderModelPreferences,
  type ProviderModelPreferencesPatch,
} from "./provider-config.js";
import {
  SPIRIT_CONFIG_SCHEMA_VERSION,
  SpiritConfigSchemaError,
  type ModelRef,
  type ProviderKeyringReference,
} from "./schema-base.js";

export type ManualModelEntry = ProviderManualModelEntry;
export type ModelPreferences = ProviderModelPreferences;
export type ProviderEntry = ProviderInstanceConfigEntry;
export type SpiritConfigFile = ExtensionSpiritConfigFile;

export {
  getProviderModelPreferences,
  SPIRIT_CONFIG_SCHEMA_VERSION,
  SpiritConfigSchemaError,
  validateExtensionProviderConfigShell,
  type ExtensionSpiritConfigFile,
  type ModelRef,
  type ProviderInstanceConfigEntry,
  type ProviderKeyringReference,
  type ProviderManualModelEntry,
  type ProviderModelPreferences,
  type ProviderModelPreferencesPatch,
};

export function emptyModelRef(): ModelRef {
  return { providerId: "", name: "" };
}

export function isEmptyModelRef(ref: ModelRef | undefined): boolean {
  return !ref || ref.providerId.trim().length === 0 || ref.name.trim().length === 0;
}

export function modelRefsEqual(a: ModelRef | undefined, b: ModelRef | undefined): boolean {
  if (!a || !b) {
    return false;
  }
  return a.providerId === b.providerId && a.name === b.name;
}

export function modelRefKey(ref: ModelRef): string {
  return `${ref.providerId}::${ref.name}`;
}

export function parseModelRef(value: unknown): ModelRef | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const providerId = typeof record["providerId"] === "string" ? record["providerId"].trim() : "";
  const name = typeof record["name"] === "string" ? record["name"].trim() : "";
  if (!providerId || !name) {
    return undefined;
  }
  return { providerId, name };
}

export function assertSpiritConfigSchemaVersion(raw: unknown): void {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new SpiritConfigSchemaError("config.json must be a JSON object.");
  }
  const version = (raw as Record<string, unknown>)["schemaVersion"];
  if (version !== SPIRIT_CONFIG_SCHEMA_VERSION) {
    throw new SpiritConfigSchemaError(
      `config.json must be schemaVersion ${SPIRIT_CONFIG_SCHEMA_VERSION} (got ${JSON.stringify(version)}).`,
    );
  }
}

export function findProviderEntry(
  providers: readonly ProviderEntry[],
  providerId: string,
): ProviderEntry | undefined {
  return providers.find((entry) => entry.id === providerId);
}

export function findManualModelByRef(
  providers: readonly ProviderEntry[],
  ref: ModelRef | undefined,
): { provider: ProviderEntry; model: ProviderManualModelEntry } | undefined {
  if (!ref || isEmptyModelRef(ref)) {
    return undefined;
  }
  const provider = findProviderEntry(providers, ref.providerId);
  if (!provider?.manualModels) {
    return undefined;
  }
  const model = provider.manualModels.find((entry) => entry.name === ref.name);
  if (!model) {
    return undefined;
  }
  return { provider, model };
}

/** Fail-fast shell validation of config.json (`schemaVersion: 1`, extension-provider format). */
export function validateSpiritConfig(raw: unknown): SpiritConfigFile {
  assertSpiritConfigSchemaVersion(raw);
  return validateExtensionProviderConfigShell(raw);
}

/**
 * Synchronously loads and validates `config.json`.
 * Returns `undefined` ONLY when the file does not exist (`ENOENT`); parse, schema, and
 * other filesystem errors throw so callers never mistake a corrupt config for an absent one.
 */
export function loadSpiritConfig(spiritDataDir: string): SpiritConfigFile | undefined {
  const filePath = configFilePath(spiritDataDir);
  let rawText: string;
  try {
    rawText = readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
  const parsed: unknown = JSON.parse(rawText);
  return validateSpiritConfig(parsed);
}
