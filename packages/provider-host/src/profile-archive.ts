import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";

import { writeJsonAtomic } from "@spiritagent/config/atomic-file";
import type { ProviderModelIntentEntry } from "@spiritagent/config/provider-config";
import {
  mergeModelProfileOverride,
  type ModelProfile,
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
  ttlMs: number;
  models: ModelProfile[];
}

export type ProviderModelArchiveWriteInput = Omit<ProviderModelArchiveRecord, "version">;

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
  modelEntry: Pick<ProviderModelIntentEntry, "name" | "profile">;
  archiveRecord?: ProviderModelArchiveRecord;
  describeModel?: (name: string) => ModelProfile | undefined;
}

export interface ResolveModelProfileResult {
  profile: ResolvedModelProfile | undefined;
  profileSource: ModelProfileSource;
  delisted: boolean;
}

/**
 * Single canonical model profile resolution rule:
 * `user` field-level override -> `archive` catalog record -> `describeModel(name)` -> `undefined`
 * (explicit unknown state). Marks `delisted: true` when a non-empty archive omits the model.
 */
export function resolveModelProfile(input: ResolveModelProfileInput): ResolveModelProfileResult {
  const { modelEntry, archiveRecord, describeModel } = input;
  const archiveModels = archiveRecord?.models;
  const catalogMatch = archiveModels?.find((candidate) => candidate.name === modelEntry.name);
  const delisted = Boolean(archiveModels && archiveModels.length > 0 && !catalogMatch);

  let base: ModelProfile | undefined;
  let baseSource: Exclude<ModelProfileSource, "unknown" | "user"> | undefined;
  if (catalogMatch) {
    base = catalogMatch;
    baseSource = "catalog";
  } else if (describeModel) {
    const described = describeModel(modelEntry.name);
    if (described) {
      base = described;
      baseSource = "described";
    }
  }

  const merged = mergeModelProfileOverride(base, modelEntry.name, modelEntry.profile);
  if (!merged) {
    return { profile: undefined, profileSource: "unknown", delisted };
  }

  const hasUserOverride =
    modelEntry.profile !== undefined && Object.keys(modelEntry.profile).length > 0;
  const profileSource: Exclude<ModelProfileSource, "unknown"> = hasUserOverride
    ? "user"
    : (baseSource ?? "user");

  return {
    profile: {
      ...merged,
      source: profileSource,
      ...(delisted ? { delisted: true } : {}),
    },
    profileSource,
    delisted,
  };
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
export function listResolvedSubagentModelSelectors(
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
