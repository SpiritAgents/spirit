import { readFileSync } from "node:fs";

import { configFilePath } from "./data-paths.js";
import {
  validateExtensionProviderConfigShell,
  type ExtensionSpiritConfigFile,
  type ProviderInstanceConfigEntry,
  type ProviderModelIntentEntry,
} from "./provider-config.js";

export const SPIRIT_CONFIG_SCHEMA_VERSION = 1 as const;

export class SpiritConfigSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpiritConfigSchemaError";
  }
}

export interface ModelRef {
  providerId: string;
  name: string;
}

export interface ProviderKeyringReference {
  service: string;
  account: string;
}

export type ModelEntry = ProviderModelIntentEntry;
export type ProviderEntry = ProviderInstanceConfigEntry;
export type SpiritConfigFile = ExtensionSpiritConfigFile;

export {
  validateExtensionProviderConfigShell,
  type ExtensionSpiritConfigFile,
  type ProviderInstanceConfigEntry,
  type ProviderModelIntentEntry,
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

export function findModelByRef(
  providers: readonly ProviderEntry[],
  ref: ModelRef | undefined,
): { provider: ProviderEntry; model: ModelEntry } | undefined {
  if (!ref || isEmptyModelRef(ref)) {
    return undefined;
  }
  const provider = findProviderEntry(providers, ref.providerId);
  if (!provider) {
    return undefined;
  }
  const model = provider.models.find((entry) => entry.name === ref.name);
  if (!model) {
    return undefined;
  }
  return { provider, model };
}

export function listAllModelRefs(providers: readonly ProviderEntry[]): ModelRef[] {
  const refs: ModelRef[] = [];
  for (const provider of providers) {
    for (const model of provider.models) {
      refs.push({ providerId: provider.id, name: model.name });
    }
  }
  return refs;
}

export function modelExistsInProvider(
  providers: readonly ProviderEntry[],
  providerId: string,
  modelName: string,
): boolean {
  const provider = findProviderEntry(providers, providerId);
  return provider?.models.some((entry) => entry.name === modelName) ?? false;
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
