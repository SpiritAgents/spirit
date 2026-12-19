import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";

import { writeJsonAtomic } from "@spiritagent/config/atomic-file";
import {
  getProviderModelPreferences,
  type ProviderInstanceConfigEntry,
  type ProviderManualModelEntry,
  type ProviderModelPreferences,
} from "@spiritagent/config/provider-config";
import {
  mergeModelProfileOverride,
  ModelKnobValidationError,
  resolveEffectiveKnobs,
  type KnobValidationField,
  type ModelProfile,
  type ModelProfileOverride,
  type ModelProfileSource,
  type ResolvedModelProfile,
} from "@spiritagent/provider";

export const PROVIDER_MODEL_ARCHIVE_DIR_NAME = "provider-models";
export const PROVIDER_MODEL_ARCHIVE_VERSION = 1 as const;

/** Persisted per-instance catalog archive stored under `<spiritDataDir>/provider-models/<id>.json`. */
export interface ProviderModelArchiveRecord {
  version: typeof PROVIDER_MODEL_ARCHIVE_VERSION;
  instanceId: string;
  extensionId: string;
  provider: string;
  fetchedAtUnixMs: number;
  credentialFingerprint: string;
  configHash?: string;
  ttlMs: number;
  models: ModelProfile[];
}

export type ProviderModelArchiveWriteInput = Omit<ProviderModelArchiveRecord, "version">;

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort((a, b) => a.localeCompare(b, "en"));
  return `{${keys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

/** Computes a deterministic SHA-256 hex digest of an instance's connection identity and config. */
export function computeInstanceConfigHash(
  entry: Pick<ProviderInstanceConfigEntry, "extensionId" | "provider" | "config" | "credentials">,
): string {
  return createHash("sha256")
    .update(
      canonicalJson({
        extensionId: entry.extensionId,
        provider: entry.provider,
        config: entry.config,
        credentials: entry.credentials ?? {},
      }),
    )
    .digest("hex");
}

/** Computes a deterministic SHA-256 hex slice fingerprinting an instance's resolved credentials. */
export function computeCredentialFingerprint(
  values: Readonly<Record<string, string | undefined>>,
): string {
  const hash = createHash("sha256");
  const sortedKeys = Object.keys(values).sort((a, b) => a.localeCompare(b, "en"));
  for (const key of sortedKeys) {
    hash.update(key);
    hash.update("\0");
    hash.update(values[key] ?? "");
    hash.update("\n");
  }
  return hash.digest("hex").slice(0, 32);
}

export function assertSafeInstanceId(instanceId: string): string {
  const trimmed = instanceId.trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    path.basename(trimmed) !== trimmed
  ) {
    throw new Error(`Invalid provider instance id: ${JSON.stringify(instanceId)}`);
  }
  return trimmed;
}

function assertSafeArchiveInstanceId(instanceId: string): string {
  return assertSafeInstanceId(instanceId);
}

function isArchiveRecord(
  value: unknown,
  expectedInstanceId: string,
): value is ProviderModelArchiveRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record["version"] === PROVIDER_MODEL_ARCHIVE_VERSION &&
    record["instanceId"] === expectedInstanceId &&
    typeof record["extensionId"] === "string" &&
    typeof record["provider"] === "string" &&
    typeof record["fetchedAtUnixMs"] === "number" &&
    Number.isFinite(record["fetchedAtUnixMs"]) &&
    typeof record["credentialFingerprint"] === "string" &&
    (record["configHash"] === undefined || typeof record["configHash"] === "string") &&
    typeof record["ttlMs"] === "number" &&
    Number.isFinite(record["ttlMs"]) &&
    Array.isArray(record["models"])
  );
}

/** Host-managed disk archive for provider model profiles (never writes back to `config.json`). */
export class ProviderModelArchive {
  readonly archiveDir: string;

  constructor(spiritDataDir: string) {
    this.archiveDir = path.join(spiritDataDir, PROVIDER_MODEL_ARCHIVE_DIR_NAME);
  }

  filePath(instanceId: string): string {
    const safeId = assertSafeArchiveInstanceId(instanceId);
    return path.join(this.archiveDir, `${safeId}.json`);
  }

  async read(
    instanceId: string,
    expectedFingerprint?: string,
    expectedConfigHash?: string,
  ): Promise<ProviderModelArchiveRecord | undefined> {
    const target = this.filePath(instanceId);
    let raw: string;
    try {
      raw = await readFile(target, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
    if (!isArchiveRecord(parsed, instanceId)) {
      return undefined;
    }
    if (expectedFingerprint !== undefined && parsed.credentialFingerprint !== expectedFingerprint) {
      return undefined;
    }
    if (expectedConfigHash !== undefined && parsed.configHash !== expectedConfigHash) {
      return undefined;
    }
    return parsed;
  }

  async write(input: ProviderModelArchiveWriteInput): Promise<ProviderModelArchiveRecord> {
    const target = this.filePath(input.instanceId);
    const record: ProviderModelArchiveRecord = {
      version: PROVIDER_MODEL_ARCHIVE_VERSION,
      instanceId: input.instanceId,
      extensionId: input.extensionId,
      provider: input.provider,
      fetchedAtUnixMs: input.fetchedAtUnixMs,
      credentialFingerprint: input.credentialFingerprint,
      ...(input.configHash !== undefined ? { configHash: input.configHash } : {}),
      ttlMs: input.ttlMs,
      models: input.models,
    };
    await writeJsonAtomic(target, record);
    return record;
  }

  async delete(instanceId: string): Promise<void> {
    await rm(this.filePath(instanceId), { force: true });
  }

  isFresh(record: ProviderModelArchiveRecord, nowMs = Date.now()): boolean {
    if (record.ttlMs <= 0) {
      return false;
    }
    return nowMs - record.fetchedAtUnixMs < record.ttlMs;
  }
}

export interface ResolveModelProfileInput {
  modelName: string;
  catalogProfile?: ModelProfile;
  manualProfile?: ModelProfileOverride;
  userOverride?: ModelProfileOverride;
  describeModel?: (name: string) => ModelProfile | undefined;
}

export interface ResolveModelProfileResult {
  profile: ResolvedModelProfile | undefined;
  profileSource: ModelProfileSource;
}

function combineProfileOverrides(
  manualProfile: ModelProfileOverride | undefined,
  userOverride: ModelProfileOverride | undefined,
): ModelProfileOverride | undefined {
  const combined: Record<string, unknown> = {};
  if (manualProfile) {
    for (const [key, value] of Object.entries(manualProfile)) {
      if (value !== undefined) {
        combined[key] = value;
      }
    }
  }
  if (userOverride) {
    for (const [key, value] of Object.entries(userOverride)) {
      if (value !== undefined) {
        combined[key] = value;
      }
    }
  }
  return Object.keys(combined).length > 0 ? (combined as ModelProfileOverride) : undefined;
}

/**
 * Single canonical model profile resolution rule:
 * 1. User preference override (`modelPreferences[name].profile`) takes highest priority.
 * 2. Valid catalog profile (`archiveRecord`) takes precedence over manual base declarations.
 * 3. For manual-only models (absent from catalog), merges defined fields of `manualProfile`
 *    and `userOverride` (with `userOverride` winning) over `describeModel(name)`.
 * 4. Otherwise returns explicit `undefined` (`"unknown"` capabilities).
 */
export function resolveModelProfile(input: ResolveModelProfileInput): ResolveModelProfileResult {
  const { modelName, catalogProfile, manualProfile, userOverride, describeModel } = input;

  if (catalogProfile) {
    const definedUserOverride = combineProfileOverrides(undefined, userOverride);
    const merged = mergeModelProfileOverride(catalogProfile, modelName, definedUserOverride);
    if (!merged) {
      return { profile: undefined, profileSource: "unknown" };
    }
    const profileSource: Exclude<ModelProfileSource, "unknown"> = definedUserOverride
      ? "user"
      : "catalog";
    return {
      profile: {
        ...merged,
        source: profileSource,
      },
      profileSource,
    };
  }

  const described = describeModel?.(modelName);
  const combinedOverride = combineProfileOverrides(manualProfile, userOverride);
  const merged = mergeModelProfileOverride(described, modelName, combinedOverride);
  if (!merged) {
    return { profile: undefined, profileSource: "unknown" };
  }

  const profileSource: Exclude<ModelProfileSource, "unknown"> = combinedOverride
    ? "user"
    : "described";

  return {
    profile: {
      ...merged,
      source: profileSource,
    },
    profileSource,
  };
}

export interface ResolveEffectiveModelsInput {
  entry: Pick<ProviderInstanceConfigEntry, "manualModels" | "modelPreferences">;
  archiveRecord?: ProviderModelArchiveRecord;
  describeModel?: (name: string) => ModelProfile | undefined;
  /** Whether the provider contribution declares catalog discovery (defaults to `true`). */
  supportsCatalog?: boolean;
}

export interface EffectiveProviderModel {
  name: string;
  inCatalog: boolean;
  isManual: boolean;
  preferences?: ProviderModelPreferences;
  manualProfile?: ModelProfileOverride;
  profile: ResolvedModelProfile | undefined;
  profileSource: ModelProfileSource;
  knobsError?: string;
  knobsErrorField?: KnobValidationField;
}

function buildEffectiveProviderModel(params: {
  name: string;
  catalogProfile: ModelProfile | undefined;
  manualEntry: ProviderManualModelEntry | undefined;
  preferences: ProviderModelPreferences | undefined;
  describeModel?: (name: string) => ModelProfile | undefined;
}): EffectiveProviderModel {
  const { name, catalogProfile, manualEntry, preferences, describeModel } = params;
  const resolved = resolveModelProfile({
    modelName: name,
    ...(catalogProfile !== undefined ? { catalogProfile } : {}),
    ...(manualEntry?.profile !== undefined ? { manualProfile: manualEntry.profile } : {}),
    ...(preferences?.profile !== undefined ? { userOverride: preferences.profile } : {}),
    ...(describeModel !== undefined ? { describeModel } : {}),
  });

  let knobsError: string | undefined;
  let knobsErrorField: KnobValidationField | undefined;
  try {
    resolveEffectiveKnobs({
      profile: resolved.profile,
      selection: preferences,
    });
  } catch (error) {
    if (error instanceof ModelKnobValidationError) {
      knobsError = error.message;
      knobsErrorField = error.field;
    }
  }

  return {
    name,
    inCatalog: catalogProfile !== undefined,
    isManual: manualEntry !== undefined,
    ...(preferences !== undefined ? { preferences: structuredClone(preferences) } : {}),
    ...(manualEntry?.profile !== undefined
      ? { manualProfile: structuredClone(manualEntry.profile) }
      : {}),
    profile: resolved.profile,
    profileSource: resolved.profileSource,
    ...(knobsError !== undefined ? { knobsError } : {}),
    ...(knobsErrorField !== undefined ? { knobsErrorField } : {}),
  };
}

/**
 * Single canonical effective model resolver shared by static inspection, runtime execution,
 * model listing, default role resolution, and subagent candidate discovery:
 *
 * `Effective Models = Valid Catalog Models + Explicit Manual Models + User Preference Overlay`
 *
 * Preferences overlay properties only and never grant membership. Catalog order is preserved,
 * manual-only models append in declaration order, and hybrid overlaps deduplicate by exact name
 * with catalog facts taking precedence while retaining `isManual: true`.
 */
export function resolveEffectiveProviderModels(
  input: ResolveEffectiveModelsInput,
): EffectiveProviderModel[] {
  const { entry, archiveRecord, describeModel, supportsCatalog = true } = input;
  const catalogByName = new Map<string, ModelProfile>();
  const manualByName = new Map<string, ProviderManualModelEntry>();
  const orderedNames: string[] = [];

  if (supportsCatalog && archiveRecord) {
    for (const model of archiveRecord.models) {
      if (!catalogByName.has(model.name)) {
        catalogByName.set(model.name, model);
        orderedNames.push(model.name);
      }
    }
  }

  for (const manual of entry.manualModels ?? []) {
    if (!manualByName.has(manual.name)) {
      manualByName.set(manual.name, manual);
      if (!catalogByName.has(manual.name)) {
        orderedNames.push(manual.name);
      }
    }
  }

  return orderedNames.map((name) =>
    buildEffectiveProviderModel({
      name,
      catalogProfile: catalogByName.get(name),
      manualEntry: manualByName.get(name),
      preferences: getProviderModelPreferences(entry, name),
      ...(describeModel !== undefined ? { describeModel } : {}),
    }),
  );
}

/** Resolves a single effective model by exact name using the canonical membership rules. */
export function resolveEffectiveProviderModel(
  input: ResolveEffectiveModelsInput,
  modelName: string,
): EffectiveProviderModel | undefined {
  const { entry, archiveRecord, describeModel, supportsCatalog = true } = input;
  const catalogProfile =
    supportsCatalog && archiveRecord
      ? archiveRecord.models.find((candidate) => candidate.name === modelName)
      : undefined;
  const manualEntry = entry.manualModels?.find((candidate) => candidate.name === modelName);
  if (!catalogProfile && !manualEntry) {
    return undefined;
  }
  return buildEffectiveProviderModel({
    name: modelName,
    catalogProfile,
    manualEntry,
    preferences: getProviderModelPreferences(entry, modelName),
    ...(describeModel !== undefined ? { describeModel } : {}),
  });
}

/**
 * Picks the initial default language model for a newly connected provider when `activeModel` is
 * unset: prefers the first effective model declaring `"languageModel"`, then the first unknown
 * (manual) model, falling back to the first effective model.
 */
export function pickDefaultActiveModelName(
  models: readonly Pick<EffectiveProviderModel, "name" | "profile">[],
): string | undefined {
  const languageModel = models.find((model) =>
    model.profile?.capabilities.includes("languageModel"),
  );
  if (languageModel) {
    return languageModel.name;
  }
  const unknownCapability = models.find((model) => model.profile === undefined);
  if (unknownCapability) {
    return unknownCapability.name;
  }
  return models[0]?.name;
}

export interface InspectedSubagentModelInput {
  name: string;
  profile: Pick<ResolvedModelProfile, "capabilities"> | undefined;
}

export interface InspectedSubagentInstanceInput {
  id: string;
  enabled?: boolean;
  status?: "ready" | "unavailable";
  credentialsConfigured?: boolean;
  models: readonly InspectedSubagentModelInput[];
}

/**
 * Pure filter over already-inspected provider instances (`registry.inspectInstances`):
 * returns sorted `instanceId::modelName` selectors ONLY for enabled, ready, credentialed
 * instances whose inspected `models[].profile` is known (never `undefined`) AND includes
 * `"languageModel"`.
 */
export function listResolvedLanguageModelSelectors(
  instances: readonly InspectedSubagentInstanceInput[],
): string[] {
  const selectors = new Set<string>();
  for (const instance of instances) {
    if (
      instance.enabled === false ||
      instance.status === "unavailable" ||
      instance.credentialsConfigured === false
    ) {
      continue;
    }
    for (const model of instance.models) {
      if (model.profile && model.profile.capabilities.includes("languageModel")) {
        selectors.add(`${instance.id}::${model.name}`);
      }
    }
  }
  return [...selectors].sort();
}
