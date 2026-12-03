import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { writeJsonAtomic } from "./atomic-file.js";
import {
  isLegacyProviderConfigEntry,
  isLegacySpiritConfig,
  validateExtensionProviderConfigShell,
  type ExtensionSpiritConfigCore,
  type ExtensionSpiritConfigFile,
  type ProviderCredentialChannel,
  type ProviderInstanceConfigEntry,
  type ProviderModelIntentEntry,
} from "./provider-config-v2.js";
import { withSpiritConfigWriteLock } from "./write-lock.js";

export const SPIRIT_CONFIG_SCHEMA_VERSION = 1 as const;

export type SpiritConfigSchemaVersion = typeof SPIRIT_CONFIG_SCHEMA_VERSION;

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

export type ProviderCredentialSlot = ProviderCredentialChannel;
export type ModelEntry = ProviderModelIntentEntry;
export type ProviderEntry = ProviderInstanceConfigEntry;
export type SpiritConfigCore = ExtensionSpiritConfigCore;
export type SpiritConfigFile = ExtensionSpiritConfigFile;

export {
  isLegacyProviderConfigEntry,
  isLegacySpiritConfig,
  validateExtensionProviderConfigShell,
  type ExtensionSpiritConfigCore,
  type ExtensionSpiritConfigFile,
  type ProviderCredentialChannel,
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

const CONFIG_FILE_NAME = "config.json";

export function loadSpiritConfig(spiritDataDir: string): SpiritConfigFile | undefined {
  const filePath = join(spiritDataDir, CONFIG_FILE_NAME);
  if (!existsSync(filePath)) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return validateSpiritConfig(parsed);
  } catch {
    return undefined;
  }
}

export async function saveSpiritConfig(
  spiritDataDir: string,
  config: SpiritConfigFile,
): Promise<void> {
  await withSpiritConfigWriteLock(spiritDataDir, async () => {
    const latest = loadSpiritConfig(spiritDataDir);
    const filePath = join(spiritDataDir, CONFIG_FILE_NAME);
    const payload: SpiritConfigFile = {
      ...config,
      ...(latest && "webHost" in latest ? { webHost: latest["webHost"] } : {}),
      schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
    };
    validateSpiritConfig(payload);
    await writeJsonAtomic(filePath, payload);
  });
}
