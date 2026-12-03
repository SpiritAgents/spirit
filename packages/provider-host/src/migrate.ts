import { readFile } from "node:fs/promises";
import path from "node:path";

import { writeJsonAtomic } from "@spiritagent/config/atomic-file";
import { providerInternalKeyAccount, type KeyringStore } from "@spiritagent/config/credentials";
import {
  isLegacySpiritConfig,
  validateExtensionProviderConfigShell,
  type ExtensionSpiritConfigFile,
  type ProviderCredentialChannel,
  type ProviderInstanceConfigEntry,
  type ProviderModelIntentEntry,
} from "@spiritagent/config/provider-config";
import {
  migrateProviderKeyringAccount,
  providerUnifiedSlotAccount,
} from "@spiritagent/config/provider-credentials";
import {
  isEmptyModelRef,
  parseModelRef,
  SPIRIT_CONFIG_SCHEMA_VERSION,
  type ModelRef,
} from "@spiritagent/config/schema";
import { withSpiritConfigWriteLock } from "@spiritagent/config/write-lock";
import {
  isJsonObject,
  isModelCapability,
  normalizeEffortToken,
  type JsonObject,
  type ModelCapability,
  type ModelProfileOverride,
  type ProviderCredentialSlotDeclaration,
  type ProviderImplementation,
  type ProviderLegacyMigrationInput,
} from "@spiritagent/provider";

type LegacyTransportKind = "openai-compatible" | "open-responses" | "anthropic" | "bedrock";

function legacyDefaultSdkPackageName(kind: LegacyTransportKind): string {
  switch (kind) {
    case "open-responses":
      return "@ai-sdk/open-responses";
    case "anthropic":
      return "@ai-sdk/anthropic";
    case "bedrock":
      return "@ai-sdk/amazon-bedrock";
    default:
      return "@ai-sdk/openai-compatible";
  }
}

const CONFIG_FILE_NAME = "config.json";
const CUSTOM_PROVIDER_ID = "custom";
const GENERIC_TRANSPORT_KINDS: ReadonlySet<LegacyTransportKind> = new Set([
  "openai-compatible",
  "open-responses",
  "anthropic",
]);
const ROLE_REF_KEYS = [
  "activeModel",
  "secondaryLanguageModel",
  "imageGenerationModel",
  "videoGenerationModel",
] as const;

export interface BuiltInContributionMigrationSpec {
  extensionId: string;
  providerId: string;
  models: { catalog: boolean; manual: boolean };
  credentialSlots?: readonly ProviderCredentialSlotDeclaration[];
}

export interface MigrateLegacySpiritConfigOptions {
  spiritDataDir: string;
  builtInContributions: readonly BuiltInContributionMigrationSpec[];
  loadExtensionMigrator?: (
    extensionId: string,
    providerId: string,
  ) =>
    | ProviderImplementation["migrateLegacyConfig"]
    | undefined
    | Promise<ProviderImplementation["migrateLegacyConfig"] | undefined>;
  dryRun?: boolean;
  keyringStore?: KeyringStore;
}

export interface SkippedLegacyProviderReport {
  id: string;
  reason: string;
}

export interface UnmappedLegacyFieldsReport {
  instanceId: string;
  fields: string[];
}

export interface MigratedKeyringAccountReport {
  from: string;
  to: string;
}

export interface ProviderMigrationReport {
  migrated: boolean;
  dryRun: boolean;
  reason?: "missing" | "already-migrated";
  migratedProviderIds: string[];
  skippedProviders: SkippedLegacyProviderReport[];
  unmappedFields: UnmappedLegacyFieldsReport[];
  migratedKeyringAccounts: MigratedKeyringAccountReport[];
  removedAgentsProviderTools: boolean;
  clearedRoleRefs: string[];
  config?: ExtensionSpiritConfigFile;
}

type UnknownRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asStringMap(value: unknown): Record<string, string> | undefined {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") {
      out[key] = entry;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function isGenericLegacyTransport(legacy: UnknownRecord): boolean {
  const rawTransport = legacy["transportKind"];
  const transportKind: LegacyTransportKind =
    typeof rawTransport === "string" ? (rawTransport as LegacyTransportKind) : "openai-compatible";
  if (!GENERIC_TRANSPORT_KINDS.has(transportKind)) {
    return false;
  }
  const sdk = typeof legacy["sdk"] === "string" ? legacy["sdk"] : undefined;
  if (sdk !== undefined && sdk !== legacyDefaultSdkPackageName(transportKind)) {
    return false;
  }
  const options = isPlainRecord(legacy["options"]) ? legacy["options"] : undefined;
  const auth = options?.["auth"];
  if (auth !== undefined) {
    return false;
  }
  return true;
}

function buildFallbackMigratedConfig(
  legacy: UnknownRecord,
  isCustomTarget: boolean,
): { config: JsonObject; unmappedFields: string[] } {
  const config: JsonObject = {};
  const unmappedFields: string[] = [];

  if (typeof legacy["apiBase"] === "string" && legacy["apiBase"].trim().length > 0) {
    config["apiBase"] = legacy["apiBase"];
  }
  if (isCustomTarget) {
    const protocol =
      typeof legacy["transportKind"] === "string" ? legacy["transportKind"] : "openai-compatible";
    config["protocol"] = protocol;
  }

  const headers = asStringMap(legacy["headers"]);
  if (headers) {
    config["headers"] = headers;
  }
  if (isJsonObject(legacy["body"])) {
    config["body"] = structuredClone(legacy["body"]);
  }

  if (isPlainRecord(legacy["options"])) {
    for (const [optKey, optValue] of Object.entries(legacy["options"])) {
      if (optValue === undefined) continue;
      if (
        (optKey === "awsRegion" ||
          optKey === "project" ||
          optKey === "location" ||
          optKey === "auth") &&
        typeof optValue === "string"
      ) {
        config[optKey] = optValue;
      } else {
        unmappedFields.push(`options.${optKey}`);
      }
    }
  }

  for (const field of ["providerTools", "fileUpload", "imageApi", "videoApi"] as const) {
    if (legacy[field] !== undefined) {
      unmappedFields.push(field);
    }
  }

  return { config, unmappedFields };
}

function convertLegacyCredentialChannels(
  legacy: UnknownRecord,
  rename: Readonly<Record<string, string>> | undefined,
): Record<string, ProviderCredentialChannel> | undefined {
  const result: Record<string, ProviderCredentialChannel> = {};
  const renameSlot = (slot: string): string => rename?.[slot] ?? slot;

  const flatApiKey: ProviderCredentialChannel = {};
  if (typeof legacy["apiKey"] === "string") {
    flatApiKey.value = legacy["apiKey"];
  }
  if (typeof legacy["apiKeyEnv"] === "string") {
    flatApiKey.env = legacy["apiKeyEnv"];
  }
  if (
    isPlainRecord(legacy["apiKeyKeyring"]) &&
    typeof legacy["apiKeyKeyring"]["service"] === "string" &&
    typeof legacy["apiKeyKeyring"]["account"] === "string"
  ) {
    flatApiKey.keyring = {
      service: legacy["apiKeyKeyring"]["service"],
      account: legacy["apiKeyKeyring"]["account"],
    };
  }
  if (Object.keys(flatApiKey).length > 0) {
    result[renameSlot("apiKey")] = flatApiKey;
  }

  if (isPlainRecord(legacy["credentials"])) {
    for (const [slot, rawChannel] of Object.entries(legacy["credentials"])) {
      if (!isPlainRecord(rawChannel)) continue;
      const channel: ProviderCredentialChannel = {};
      if (typeof rawChannel["value"] === "string") channel.value = rawChannel["value"];
      if (typeof rawChannel["env"] === "string") channel.env = rawChannel["env"];
      if (
        isPlainRecord(rawChannel["keyring"]) &&
        typeof rawChannel["keyring"]["service"] === "string" &&
        typeof rawChannel["keyring"]["account"] === "string"
      ) {
        channel.keyring = {
          service: rawChannel["keyring"]["service"],
          account: rawChannel["keyring"]["account"],
        };
      }
      if (Object.keys(channel).length > 0) {
        const targetSlot = renameSlot(slot);
        result[targetSlot] = { ...result[targetSlot], ...channel };
      }
    }
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

function convertLegacyModels(
  legacy: UnknownRecord,
  target: BuiltInContributionMigrationSpec,
): ProviderModelIntentEntry[] {
  const rawModels = Array.isArray(legacy["models"]) ? legacy["models"] : [];
  const inheritedEffort = normalizeEffortToken(legacy["effort"] ?? legacy["reasoningEffort"]);
  const inheritedMode =
    typeof legacy["reasoningMode"] === "string" && legacy["reasoningMode"].trim().length > 0
      ? legacy["reasoningMode"]
      : undefined;
  const inheritedServiceTier =
    typeof legacy["serviceTier"] === "string" && legacy["serviceTier"].trim().length > 0
      ? legacy["serviceTier"]
      : undefined;

  const converted: ProviderModelIntentEntry[] = [];
  const seenNames = new Set<string>();

  for (const rawModel of rawModels) {
    if (!isPlainRecord(rawModel)) continue;
    const name = typeof rawModel["name"] === "string" ? rawModel["name"].trim() : "";
    if (!name || seenNames.has(name)) continue;
    seenNames.add(name);

    const entry: ProviderModelIntentEntry = { name };

    const effort =
      normalizeEffortToken(rawModel["effort"] ?? rawModel["reasoningEffort"]) ?? inheritedEffort;
    if (effort !== undefined) {
      entry.effort = effort;
    }

    if (typeof rawModel["thinkingEnabled"] === "boolean") {
      entry.thinkingEnabled = rawModel["thinkingEnabled"];
    }

    const serviceTier =
      typeof rawModel["serviceTier"] === "string" && rawModel["serviceTier"].trim().length > 0
        ? rawModel["serviceTier"]
        : inheritedServiceTier;
    if (serviceTier !== undefined) {
      entry.serviceTier = serviceTier;
    }

    const mode =
      typeof rawModel["reasoningMode"] === "string" && rawModel["reasoningMode"].trim().length > 0
        ? rawModel["reasoningMode"]
        : inheritedMode;
    if (mode !== undefined) {
      entry.mode = mode;
    }

    // Drop catalog-materialized capabilities unless the target contribution has no catalog.
    if (!target.models.catalog) {
      const profile: ModelProfileOverride = {};
      const rawCaps = rawModel["capabilities"] ?? legacy["capabilities"];
      if (Array.isArray(rawCaps)) {
        const validCaps = rawCaps.filter((cap): cap is ModelCapability => isModelCapability(cap));
        if (validCaps.length > 0) {
          profile.capabilities = validCaps;
        }
      }
      const contextLength = rawModel["contextLength"] ?? legacy["contextLength"];
      if (
        typeof contextLength === "number" &&
        Number.isFinite(contextLength) &&
        contextLength > 0
      ) {
        profile.contextLength = contextLength;
      }
      const outputLimit = rawModel["outputLimit"] ?? legacy["outputLimit"];
      if (typeof outputLimit === "number" && Number.isFinite(outputLimit) && outputLimit > 0) {
        profile.outputLimit = outputLimit;
      }
      if (Object.keys(profile).length > 0) {
        entry.profile = profile;
      }
    }

    converted.push(entry);
  }

  return converted;
}

/**
 * One-time structural migrator converting a legacy `config.json` (providers with `apiBase` and
 * without `extensionId`) and its keyring accounts into the extension-provider format.
 */
export async function migrateLegacySpiritConfig(
  options: MigrateLegacySpiritConfigOptions,
): Promise<ProviderMigrationReport> {
  const dryRun = options.dryRun === true;
  const run = async (): Promise<ProviderMigrationReport> => {
    const filePath = path.join(options.spiritDataDir, CONFIG_FILE_NAME);
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return {
          migrated: false,
          dryRun,
          reason: "missing",
          migratedProviderIds: [],
          skippedProviders: [],
          unmappedFields: [],
          migratedKeyringAccounts: [],
          removedAgentsProviderTools: false,
          clearedRoleRefs: [],
        };
      }
      throw error;
    }

    if (!isLegacySpiritConfig(raw)) {
      return {
        migrated: false,
        dryRun,
        reason: "already-migrated",
        migratedProviderIds: [],
        skippedProviders: [],
        unmappedFields: [],
        migratedKeyringAccounts: [],
        removedAgentsProviderTools: false,
        clearedRoleRefs: [],
      };
    }

    const record = raw as UnknownRecord;
    const rawProviders = Array.isArray(record["providers"]) ? record["providers"] : [];
    const builtInByProviderId = new Map<string, BuiltInContributionMigrationSpec>(
      options.builtInContributions.map((spec) => [spec.providerId, spec]),
    );
    const customTarget = builtInByProviderId.get(CUSTOM_PROVIDER_ID);

    const migratedProviders: ProviderInstanceConfigEntry[] = [];
    const migratedProviderIds: string[] = [];
    const skippedProviders: SkippedLegacyProviderReport[] = [];
    const unmappedFields: UnmappedLegacyFieldsReport[] = [];
    const migratedKeyringAccounts: MigratedKeyringAccountReport[] = [];

    const keyringOptions =
      options.keyringStore !== undefined ? { store: options.keyringStore } : {};

    for (const rawEntry of rawProviders) {
      if (!isPlainRecord(rawEntry)) {
        continue;
      }
      const id = typeof rawEntry["id"] === "string" ? rawEntry["id"].trim() : "";
      if (!id) {
        skippedProviders.push({ id: "(missing-id)", reason: "Legacy provider entry has no id." });
        continue;
      }

      const directTarget = builtInByProviderId.get(id);
      const target =
        directTarget ??
        (customTarget && isGenericLegacyTransport(rawEntry) ? customTarget : undefined);

      if (!target) {
        skippedProviders.push({
          id,
          reason:
            "No matching built-in provider extension and transport/SDK is not a generic protocol.",
        });
        continue;
      }

      const migrationInput: ProviderLegacyMigrationInput = {
        id,
        apiBase: typeof rawEntry["apiBase"] === "string" ? rawEntry["apiBase"] : "",
        ...(typeof rawEntry["transportKind"] === "string"
          ? { transportKind: rawEntry["transportKind"] }
          : {}),
        ...(typeof rawEntry["sdk"] === "string" ? { sdk: rawEntry["sdk"] } : {}),
        ...(asStringMap(rawEntry["headers"]) ? { headers: asStringMap(rawEntry["headers"])! } : {}),
        ...(isJsonObject(rawEntry["body"]) ? { body: rawEntry["body"] } : {}),
        ...(isJsonObject(rawEntry["options"]) ? { options: rawEntry["options"] } : {}),
        ...(typeof rawEntry["imageApi"] === "string" ? { imageApi: rawEntry["imageApi"] } : {}),
        ...(typeof rawEntry["videoApi"] === "string" ? { videoApi: rawEntry["videoApi"] } : {}),
      };

      const extensionMigrator = options.loadExtensionMigrator
        ? await options.loadExtensionMigrator(target.extensionId, target.providerId)
        : undefined;

      let migratedConfig: JsonObject;
      let entryUnmapped: string[] = [];
      let credentialSlotRename: Record<string, string> | undefined;

      if (extensionMigrator) {
        const converted = extensionMigrator(migrationInput);
        migratedConfig = converted.config;
        entryUnmapped = converted.unmappedFields ?? [];
        credentialSlotRename = converted.credentialSlotRename;
      } else {
        const fallback = buildFallbackMigratedConfig(
          rawEntry,
          target.providerId === CUSTOM_PROVIDER_ID,
        );
        migratedConfig = fallback.config;
        entryUnmapped = fallback.unmappedFields;
      }

      if (entryUnmapped.length > 0) {
        unmappedFields.push({ instanceId: id, fields: entryUnmapped });
      }

      const credentials = convertLegacyCredentialChannels(rawEntry, credentialSlotRename);
      const models = convertLegacyModels(rawEntry, target);

      const newEntry: ProviderInstanceConfigEntry = {
        id,
        extensionId: target.extensionId,
        provider: target.providerId,
        ...(typeof rawEntry["label"] === "string" ? { label: rawEntry["label"] } : {}),
        config: migratedConfig,
        ...(credentials ? { credentials } : {}),
        models,
      };
      migratedProviders.push(newEntry);
      migratedProviderIds.push(id);

      // Migrate internal keyring accounts only when not dryRun.
      const apiKeyTargetSlot = credentialSlotRename?.["apiKey"] ?? "apiKey";
      const legacyApiKeyAccount = providerInternalKeyAccount(id);
      const unifiedApiKeyAccount = providerUnifiedSlotAccount(id, apiKeyTargetSlot);
      if (!dryRun) {
        if (
          migrateProviderKeyringAccount(legacyApiKeyAccount, unifiedApiKeyAccount, keyringOptions)
        ) {
          migratedKeyringAccounts.push({ from: legacyApiKeyAccount, to: unifiedApiKeyAccount });
        }
      } else {
        const existingVal = options.keyringStore?.getPassword("Spirit", legacyApiKeyAccount);
        if (existingVal !== undefined) {
          migratedKeyringAccounts.push({ from: legacyApiKeyAccount, to: unifiedApiKeyAccount });
        }
      }

      // Migrate oauth or any explicitly renamed non-apiKey slots (`provider::{id}::{oldSlot}` -> `provider::{id}::{newSlot}`).
      const renameEntries = Object.entries(credentialSlotRename ?? {}).filter(
        ([oldSlot, newSlot]) => oldSlot !== "apiKey" && oldSlot !== newSlot,
      );
      for (const [oldSlot, newSlot] of renameEntries) {
        const fromAccount = providerUnifiedSlotAccount(id, oldSlot);
        const toAccount = providerUnifiedSlotAccount(id, newSlot);
        if (!dryRun) {
          if (migrateProviderKeyringAccount(fromAccount, toAccount, keyringOptions)) {
            migratedKeyringAccounts.push({ from: fromAccount, to: toAccount });
          }
        } else {
          const existingVal = options.keyringStore?.getPassword("Spirit", fromAccount);
          if (existingVal !== undefined) {
            migratedKeyringAccounts.push({ from: fromAccount, to: toAccount });
          }
        }
      }
    }

    // Build migrated top-level config, preserving unrelated sections and dropping agents.providerTools.
    const nextRaw: UnknownRecord = {
      ...record,
      schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
      providers: migratedProviders,
    };

    let removedAgentsProviderTools = false;
    if (isPlainRecord(nextRaw["agents"]) && "providerTools" in nextRaw["agents"]) {
      const { providerTools: _removed, ...restAgents } = nextRaw["agents"];
      nextRaw["agents"] = restAgents;
      removedAgentsProviderTools = true;
    }

    const modelsByInstance = new Map<string, Set<string>>(
      migratedProviders.map((entry) => [entry.id, new Set(entry.models.map((m) => m.name))]),
    );
    const clearedRoleRefs: string[] = [];

    for (const roleKey of ROLE_REF_KEYS) {
      if (!(roleKey in nextRaw) || nextRaw[roleKey] === undefined) {
        continue;
      }
      const parsed: ModelRef | undefined = parseModelRef(nextRaw[roleKey]);
      if (!parsed || isEmptyModelRef(parsed)) {
        delete nextRaw[roleKey];
        continue;
      }
      const validModels = modelsByInstance.get(parsed.providerId);
      if (validModels && validModels.has(parsed.name)) {
        nextRaw[roleKey] = parsed;
      } else {
        delete nextRaw[roleKey];
        clearedRoleRefs.push(roleKey);
      }
    }

    const validated = validateExtensionProviderConfigShell(nextRaw);
    if (!dryRun) {
      await writeJsonAtomic(filePath, validated);
    }

    return {
      migrated: true,
      dryRun,
      migratedProviderIds,
      skippedProviders,
      unmappedFields,
      migratedKeyringAccounts,
      removedAgentsProviderTools,
      clearedRoleRefs,
      config: validated,
    };
  };

  if (dryRun) {
    return run();
  }
  return withSpiritConfigWriteLock(options.spiritDataDir, run);
}
