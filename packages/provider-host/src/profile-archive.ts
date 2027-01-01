import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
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
  supportsConversationModel,
  type KnobValidationField,
  type ModelProfile,
  type ModelProfileOverride,
  type ModelProfileSource,
  type ProviderInstance,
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

/**
 * Zero-allocation deep equality for JSON-shaped values (treating omitted object properties and
 * `undefined`-valued properties as equivalent, matching `canonicalJson` semantics while
 * short-circuiting on the first difference).
 */
export function deepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a === "number" && typeof b === "number") {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  const aIsArray = Array.isArray(a);
  const bIsArray = Array.isArray(b);
  if (aIsArray !== bIsArray) {
    return false;
  }
  if (aIsArray) {
    const arrA = a as readonly unknown[];
    const arrB = b as readonly unknown[];
    if (arrA.length !== arrB.length) {
      return false;
    }
    for (let i = 0; i < arrA.length; i += 1) {
      if (!deepEqualJson(arrA[i], arrB[i])) {
        return false;
      }
    }
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  let definedCountA = 0;
  for (const key in recA) {
    if (!Object.prototype.hasOwnProperty.call(recA, key)) {
      continue;
    }
    const valA = recA[key];
    if (valA === undefined) {
      continue;
    }
    definedCountA += 1;
    if (!Object.prototype.hasOwnProperty.call(recB, key)) {
      return false;
    }
    if (!deepEqualJson(valA, recB[key])) {
      return false;
    }
  }
  let definedCountB = 0;
  for (const key in recB) {
    if (!Object.prototype.hasOwnProperty.call(recB, key)) {
      continue;
    }
    if (recB[key] !== undefined) {
      definedCountB += 1;
      if (definedCountB > definedCountA) {
        return false;
      }
    }
  }
  return definedCountA === definedCountB;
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

const MAX_ARCHIVE_CACHE_ENTRIES = 64;

interface ArchiveFileState {
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly size: bigint;
  readonly ino: bigint;
}

function sameArchiveFile(a: ArchiveFileState, b: ArchiveFileState): boolean {
  return a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.size === b.size && a.ino === b.ino;
}

interface PendingArchiveRead {
  readonly instanceId: string;
  readonly fileStat: ArchiveFileState;
  readonly result: Promise<ProviderModelArchiveRecord | undefined>;
}

interface CachedArchiveEntry extends ArchiveFileState {
  readonly record: ProviderModelArchiveRecord;
  readonly modelsByName: ReadonlyMap<string, ModelProfile>;
}

const ARCHIVE_MODELS_BY_NAME = new WeakMap<
  ProviderModelArchiveRecord,
  ReadonlyMap<string, ModelProfile>
>();

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepFreeze(value[i]);
    }
  } else {
    const record = value as Record<string, unknown>;
    for (const key in record) {
      if (Object.prototype.hasOwnProperty.call(record, key)) {
        deepFreeze(record[key]);
      }
    }
  }
  return value;
}

function buildModelsByNameIndex(models: readonly ModelProfile[]): Map<string, ModelProfile> {
  const index = new Map<string, ModelProfile>();
  for (let i = 0; i < models.length; i += 1) {
    const model = models[i];
    if (model && typeof model.name === "string" && !index.has(model.name)) {
      index.set(model.name, model);
    }
  }
  return index;
}

async function readArchiveFile(
  target: string,
  instanceId: string,
): Promise<ProviderModelArchiveRecord | undefined> {
  let raw: string;
  try {
    raw = await readFile(target, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return isArchiveRecord(parsed, instanceId) ? deepFreeze(parsed) : undefined;
}

/** Host-managed disk archive for provider model profiles (never writes back to `config.json`). */
export class ProviderModelArchive {
  readonly archiveDir: string;
  private readonly cache = new Map<string, CachedArchiveEntry>();
  private readonly pendingReads = new Map<string, PendingArchiveRead>();

  constructor(spiritDataDir: string) {
    this.archiveDir = path.join(spiritDataDir, PROVIDER_MODEL_ARCHIVE_DIR_NAME);
  }

  filePath(instanceId: string): string {
    const safeId = assertSafeArchiveInstanceId(instanceId);
    return path.join(this.archiveDir, `${safeId}.json`);
  }

  private invalidate(safeId: string): void {
    this.cache.delete(safeId);
    this.pendingReads.delete(safeId);
  }

  private putCache(
    safeId: string,
    fileStat: BigIntStats,
    record: ProviderModelArchiveRecord,
  ): void {
    const modelsByName = buildModelsByNameIndex(record.models);
    ARCHIVE_MODELS_BY_NAME.set(record, modelsByName);
    this.cache.delete(safeId);
    if (this.cache.size >= MAX_ARCHIVE_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(safeId, {
      mtimeNs: fileStat.mtimeNs,
      ctimeNs: fileStat.ctimeNs,
      size: fileStat.size,
      ino: fileStat.ino,
      record,
      modelsByName,
    });
  }

  async read(
    instanceId: string,
    expectedFingerprint?: string,
    expectedConfigHash?: string,
  ): Promise<ProviderModelArchiveRecord | undefined> {
    const safeId = assertSafeArchiveInstanceId(instanceId);
    const target = path.join(this.archiveDir, `${safeId}.json`);

    // Stat before reading so a concurrent replacement can never tag stale bytes with a newer stat.
    let fileStat: BigIntStats;
    try {
      fileStat = await stat(target, { bigint: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.invalidate(safeId);
        return undefined;
      }
      throw error;
    }

    const cached = this.cache.get(safeId);
    let record: ProviderModelArchiveRecord | undefined;
    if (cached && sameArchiveFile(cached, fileStat)) {
      this.cache.delete(safeId);
      this.cache.set(safeId, cached);
      record = cached.record;
    } else {
      const pending = this.pendingReads.get(safeId);
      if (pending?.instanceId === instanceId && sameArchiveFile(pending.fileStat, fileStat)) {
        record = await pending.result;
      } else {
        const result = readArchiveFile(target, instanceId);
        this.pendingReads.set(safeId, { instanceId, fileStat, result });
        try {
          record = await result;
        } finally {
          // A replacement or deletion can supersede this read before it settles.
          if (this.pendingReads.get(safeId)?.result === result) {
            this.pendingReads.delete(safeId);
            if (record) this.putCache(safeId, fileStat, record);
            else this.cache.delete(safeId);
          }
        }
      }
    }

    if (!record || record.instanceId !== instanceId) {
      return undefined;
    }
    if (expectedFingerprint !== undefined && record.credentialFingerprint !== expectedFingerprint) {
      return undefined;
    }
    if (expectedConfigHash !== undefined && record.configHash !== expectedConfigHash) {
      return undefined;
    }
    return record;
  }

  async write(input: ProviderModelArchiveWriteInput): Promise<ProviderModelArchiveRecord> {
    const safeId = assertSafeArchiveInstanceId(input.instanceId);
    const target = path.join(this.archiveDir, `${safeId}.json`);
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
    this.invalidate(safeId);
    await writeJsonAtomic(target, record);
    this.invalidate(safeId);
    return record;
  }

  async delete(instanceId: string): Promise<void> {
    const safeId = assertSafeArchiveInstanceId(instanceId);
    this.invalidate(safeId);
    await rm(path.join(this.archiveDir, `${safeId}.json`), { force: true });
    this.invalidate(safeId);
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
  protocol?: string;
  catalogProfile?: ModelProfile;
  manualProfile?: ModelProfileOverride;
  userOverride?: ModelProfileOverride;
  describeModel?: ProviderInstance["describeModel"];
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

  const described = describeModel?.(modelName, input.protocol);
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
  describeModel?: ProviderInstance["describeModel"];
  /** Whether the provider contribution declares catalog discovery (defaults to `true`). */
  supportsCatalog?: boolean;
  /** Native session modes belong to the harness permission protocol. */
  harness?: boolean;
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
  harness: boolean;
  name: string;
  catalogProfile: ModelProfile | undefined;
  manualEntry: ProviderManualModelEntry | undefined;
  preferences: ProviderModelPreferences | undefined;
  describeModel?: ProviderInstance["describeModel"];
}): EffectiveProviderModel {
  const { name, catalogProfile, manualEntry, describeModel } = params;
  const preferences = params.preferences && structuredClone(params.preferences);
  if (params.harness && preferences) {
    delete preferences.mode;
    if (preferences.profile) delete preferences.profile.modes;
  }
  const resolved = resolveModelProfile({
    modelName: name,
    ...(manualEntry?.protocol !== undefined ? { protocol: manualEntry.protocol } : {}),
    ...(catalogProfile !== undefined ? { catalogProfile } : {}),
    ...(manualEntry?.profile !== undefined ? { manualProfile: manualEntry.profile } : {}),
    ...(preferences?.profile !== undefined ? { userOverride: preferences.profile } : {}),
    ...(describeModel !== undefined ? { describeModel } : {}),
  });

  // Filter at resolution, including archived catalogs and user profile overrides.
  if (params.harness && resolved.profile) delete resolved.profile.modes;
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
    ...(preferences !== undefined ? { preferences } : {}),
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
 * model listing, default model resolution, and tool catalog discovery:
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
      harness: input.harness === true,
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
  let catalogProfile: ModelProfile | undefined;
  if (supportsCatalog && archiveRecord) {
    const indexed = ARCHIVE_MODELS_BY_NAME.get(archiveRecord);
    catalogProfile = indexed
      ? indexed.get(modelName)
      : archiveRecord.models.find((candidate) => candidate?.name === modelName);
  }
  const manualEntry = entry.manualModels?.find((candidate) => candidate.name === modelName);
  if (!catalogProfile && !manualEntry) {
    return undefined;
  }
  return buildEffectiveProviderModel({
    name: modelName,
    catalogProfile,
    manualEntry,
    harness: input.harness === true,
    preferences: getProviderModelPreferences(entry, modelName),
    ...(describeModel !== undefined ? { describeModel } : {}),
  });
}

/** Prefer a declared language model, then a manual chat endpoint, then a direct operation. */
export function pickDefaultActiveModelName(
  models: readonly Pick<EffectiveProviderModel, "name" | "profile" | "isManual">[],
  provider: { capabilities: readonly string[]; modelCapabilities?: readonly { id: string }[] },
): string | undefined {
  if (provider.capabilities.includes("chat") || provider.capabilities.includes("harness")) {
    const language = models.find((model) => model.profile?.capabilities.includes("languageModel"));
    if (language) return language.name;
    const manual = models.find((model) => model.isManual && !model.profile);
    if (manual) return manual.name;
  }
  return models.find((model) => supportsConversationModel(model, provider))?.name;
}
