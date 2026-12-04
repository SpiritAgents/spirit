import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { writeJsonAtomic } from "@spiritagent/config/atomic-file";
import {
  isEmptyModelRef,
  SPIRIT_CONFIG_SCHEMA_VERSION,
  type ModelRef,
} from "@spiritagent/config/schema";
import {
  validateExtensionProviderConfigShell,
  type ExtensionSpiritConfigFile,
  type ProviderCredentialChannel,
  type ProviderInstanceConfigEntry,
  type ProviderModelIntentEntry,
} from "@spiritagent/config/provider-config";
import {
  deleteAllProviderInstanceCredentialsLocked,
  deleteProviderCredentialSlotLocked,
  resolveProviderCredentialSlot,
  setProviderCredentialSlotLocked,
} from "@spiritagent/config/provider-credentials";
import { withSpiritConfigWriteLock } from "@spiritagent/config/write-lock";
import type { HostExtensionProviderContribution } from "@spiritagent/extensions";
import {
  isConnectFormFieldVisible,
  validateProviderConfigAgainstSchema,
  type AuthorizationStep,
  type JsonObject,
  type ProviderAuthorizationContext,
} from "@spiritagent/provider";

import { ProviderInstanceUnavailableError, ProviderLoopbackUnavailableError } from "./errors.js";
import { assertSafeInstanceId, type ProviderModelArchiveRecord } from "./profile-archive.js";
import type { ProviderHostRegistry } from "./registry.js";

const CONFIG_FILE_NAME = "config.json";

const ROLE_REF_KEYS = [
  "activeModel",
  "secondaryLanguageModel",
  "imageGenerationModel",
  "videoGenerationModel",
] as const;

export type ProviderRoleRefKey = (typeof ROLE_REF_KEYS)[number];

function normalizeInstanceSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

/**
 * Allocates a unique instance ID: the first instance uses `baseId` (or normalized `requestedSlug`);
 * collisions append `-2`, `-3`, ... until unused.
 */
export function allocateInstanceId(
  existingIds: Iterable<string>,
  baseId: string,
  requestedSlug?: string,
): string {
  const taken = new Set<string>();
  for (const id of existingIds) {
    taken.add(id);
  }
  const preferred = normalizeInstanceSlug(requestedSlug ?? baseId) || normalizeInstanceSlug(baseId);
  if (!preferred) {
    throw new Error("Cannot allocate a provider instance ID from an empty baseId.");
  }
  if (!taken.has(preferred)) {
    return preferred;
  }
  let suffix = 2;
  while (taken.has(`${preferred}-${suffix}`)) {
    suffix += 1;
  }
  return `${preferred}-${suffix}`;
}

export async function readExtensionSpiritConfig(
  spiritDataDir: string,
): Promise<ExtensionSpiritConfigFile> {
  const filePath = path.join(spiritDataDir, CONFIG_FILE_NAME);
  try {
    const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    return validateExtensionProviderConfigShell(raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
        providers: [],
      };
    }
    throw error;
  }
}

async function updateExtensionSpiritConfigLocked<T>(
  spiritDataDir: string,
  mutate: (current: ExtensionSpiritConfigFile) => {
    next: ExtensionSpiritConfigFile;
    result: T;
  },
): Promise<{ config: ExtensionSpiritConfigFile; result: T }> {
  const filePath = path.join(spiritDataDir, CONFIG_FILE_NAME);
  return withSpiritConfigWriteLock(spiritDataDir, async () => {
    const current = await readExtensionSpiritConfig(spiritDataDir);
    const { next, result } = mutate(current);
    const validated = validateExtensionProviderConfigShell(next);
    await writeJsonAtomic(filePath, validated);
    return { config: validated, result };
  });
}

function applyConnectFormDefaults(
  contribution: HostExtensionProviderContribution,
  inputConfig: JsonObject,
): JsonObject {
  const config: JsonObject = structuredClone(inputConfig);
  const declaredConfigKeys = new Set(
    contribution.connectForm.fields
      .filter((field) => field.target === "config")
      .map((field) => field.key),
  );
  const visibleValues: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (!declaredConfigKeys.has(key) && value !== undefined) {
      visibleValues[key] = value;
    }
  }

  for (const field of contribution.connectForm.fields) {
    if (!isConnectFormFieldVisible(field, visibleValues)) {
      continue;
    }
    if (field.target === "config") {
      if (config[field.key] === undefined && field.default !== undefined) {
        config[field.key] = field.default;
      }
      if (config[field.key] !== undefined) {
        visibleValues[field.key] = config[field.key];
      }
    }
  }
  return config;
}

function validateConnectFormSubmission(
  contribution: HostExtensionProviderContribution,
  config: JsonObject,
  credentials: Readonly<Record<string, string | undefined>>,
  credentialChannels: Readonly<Record<string, ProviderCredentialChannel>> | undefined,
  existingInstanceId: string | undefined,
  registry: ProviderHostRegistry,
): string[] {
  const errors: string[] = [];
  const declaredFieldKeys = new Set(contribution.connectForm.fields.map((field) => field.key));
  const visibleValues: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (!declaredFieldKeys.has(key) && value !== undefined) {
      visibleValues[key] = value;
    }
  }

  for (const field of contribution.connectForm.fields) {
    if (!isConnectFormFieldVisible(field, visibleValues)) {
      continue;
    }
    if (field.target === "config") {
      if (config[field.key] !== undefined) {
        visibleValues[field.key] = config[field.key];
      }
    } else if (credentials[field.key] !== undefined) {
      visibleValues[field.key] = credentials[field.key];
    }

    if (!field.required) {
      continue;
    }
    if (field.target === "config") {
      const val = config[field.key];
      const missing =
        val === undefined || val === null || (typeof val === "string" && val.trim().length === 0);
      if (missing) {
        errors.push(`Missing required field "${field.key}".`);
      }
    } else {
      const provided = credentials[field.key]?.trim();
      const channel = credentialChannels?.[field.key];
      const resolved =
        provided ||
        (existingInstanceId
          ? resolveProviderCredentialSlot(existingInstanceId, field.key, channel, {
              ...(registry.envOverride !== undefined ? { env: registry.envOverride } : {}),
              ...(registry.keyringStoreOverride !== undefined
                ? { store: registry.keyringStoreOverride }
                : {}),
            })
          : channel
            ? resolveProviderCredentialSlot("__pending__", field.key, channel, {
                ...(registry.envOverride !== undefined ? { env: registry.envOverride } : {}),
                ...(registry.keyringStoreOverride !== undefined
                  ? { store: registry.keyringStoreOverride }
                  : {}),
              })
            : undefined);
      if (!resolved) {
        errors.push(`Missing required credential "${field.key}".`);
      }
    }
  }

  return errors;
}

function assertDeclaredCredentialSlots(
  contribution: HostExtensionProviderContribution,
  slotKeys: Iterable<string>,
): void {
  const allowed = new Set(contribution.credentialSlots.map((slot) => slot.key));
  for (const key of slotKeys) {
    if (!allowed.has(key)) {
      throw new Error(
        `Credential slot "${key}" is not declared by provider "${contribution.id}" (allowed: ${[...allowed].join(", ") || "none"}).`,
      );
    }
  }
}

export interface ConnectProviderInstanceRequest {
  extensionId: string;
  providerId: string;
  /** Existing instance ID to reconnect, or omit to allocate a fresh instance ID. */
  instanceId?: string;
  /** Optional preferred kebab-case slug when allocating a new instance ID. */
  requestedSlug?: string;
  label?: string;
  enabled?: boolean;
  config?: JsonObject;
  /** Plaintext secrets to store in internal keyring slots under cross-process lock. */
  credentials?: Record<string, string>;
  /** Explicit credential channel declarations (e.g. `{ env: "..." }` or external keyring). */
  credentialChannels?: Record<string, ProviderCredentialChannel>;
  models?: ProviderModelIntentEntry[];
  /** Explicit role ref or `true` to set `activeModel` to the first model when currently unset. */
  setActiveModel?: ModelRef | boolean;
  /** Skip `testConnection` (defaults to `false`). */
  skipTestConnection?: boolean;
  /** Prime the model profile archive via `refreshCatalog` after connecting (defaults to `false`). */
  primeCatalog?: boolean;
  signal?: AbortSignal;
}

export interface ConnectProviderInstanceResult {
  instance: ProviderInstanceConfigEntry;
  config: ExtensionSpiritConfigFile;
  archive?: ProviderModelArchiveRecord;
}

/**
 * Shared connect orchestrator invoked by both Daemon RPC and ACP `--setup`:
 * validates `connectForm` + `configSchema`, writes credentials under cross-process lock,
 * tests connectivity, optionally primes the model archive, and persists into `config.json`
 * under `withSpiritConfigWriteLock` without disturbing unrelated config sections.
 */
export async function connectProviderInstance(
  registry: ProviderHostRegistry,
  request: ConnectProviderInstanceRequest,
): Promise<ConnectProviderInstanceResult> {
  const ext = await registry.extensionManager.get(request.extensionId);
  if (!ext) {
    throw new ProviderInstanceUnavailableError(
      request.instanceId ?? request.providerId,
      "extension-missing",
      `Extension "${request.extensionId}" is not installed.`,
    );
  }
  if (!ext.enabled) {
    throw new ProviderInstanceUnavailableError(
      request.instanceId ?? request.providerId,
      "extension-disabled",
      `Extension "${request.extensionId}" is disabled.`,
    );
  }
  const contribution = ext.manifest.contributes?.providers?.find(
    (candidate) => candidate.id === request.providerId,
  );
  if (!contribution) {
    throw new ProviderInstanceUnavailableError(
      request.instanceId ?? request.providerId,
      "contribution-missing",
      `Extension "${request.extensionId}" does not contribute provider "${request.providerId}".`,
    );
  }

  if (request.instanceId !== undefined) {
    assertSafeInstanceId(request.instanceId);
  }

  const preConfig = await readExtensionSpiritConfig(registry.spiritDataDir);
  const existingEntry =
    request.instanceId !== undefined
      ? preConfig.providers.find((existing) => existing.id === request.instanceId)
      : undefined;
  const isNewInstance = existingEntry === undefined;
  const instanceId =
    request.instanceId ??
    allocateInstanceId(
      preConfig.providers.map((existing) => existing.id),
      request.providerId,
      request.requestedSlug,
    );

  const plaintextCredentials = request.credentials ?? {};
  const effectiveCredentialChannels =
    request.credentialChannels !== undefined
      ? request.credentialChannels
      : existingEntry?.credentials;
  assertDeclaredCredentialSlots(contribution, [
    ...Object.keys(plaintextCredentials),
    ...Object.keys(request.credentialChannels ?? {}),
  ]);

  const normalizedConfig = applyConnectFormDefaults(contribution, request.config ?? {});
  const formErrors = validateConnectFormSubmission(
    contribution,
    normalizedConfig,
    plaintextCredentials,
    effectiveCredentialChannels,
    existingEntry?.id,
    registry,
  );
  const schemaErrors = validateProviderConfigAgainstSchema(
    contribution.configSchema,
    normalizedConfig,
  );
  const allErrors = [...formErrors, ...schemaErrors];
  if (allErrors.length > 0) {
    throw new Error(`Invalid provider connection settings: ${allErrors.join(" ")}`);
  }

  const candidateEntry: ProviderInstanceConfigEntry = {
    id: instanceId,
    extensionId: request.extensionId,
    provider: request.providerId,
    ...(request.label !== undefined ? { label: request.label } : {}),
    ...(request.enabled !== undefined ? { enabled: request.enabled } : {}),
    config: normalizedConfig,
    ...(effectiveCredentialChannels && Object.keys(effectiveCredentialChannels).length > 0
      ? { credentials: structuredClone(effectiveCredentialChannels) }
      : {}),
    models: structuredClone(request.models ?? []),
  };

  // Test connectivity with an in-memory credential overlay so failed reconnects never clobber
  // existing OS keyring secrets.
  const overlayCredentials: Record<string, ProviderCredentialChannel> = {
    ...(effectiveCredentialChannels ? structuredClone(effectiveCredentialChannels) : {}),
  };
  const trimmedPlaintextSlots: Array<[string, string]> = [];
  for (const [slot, value] of Object.entries(plaintextCredentials)) {
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      trimmedPlaintextSlots.push([slot, trimmed]);
      overlayCredentials[slot] = { ...overlayCredentials[slot], value: trimmed };
    }
  }

  const testCandidateEntry: ProviderInstanceConfigEntry = {
    ...candidateEntry,
    ...(Object.keys(overlayCredentials).length > 0 ? { credentials: overlayCredentials } : {}),
  };

  const testCandidateConfig: ExtensionSpiritConfigFile = {
    ...preConfig,
    providers: [
      ...preConfig.providers.filter((existing) => existing.id !== instanceId),
      testCandidateEntry,
    ],
  };

  try {
    if (!request.skipTestConnection) {
      await registry.testInstanceConnection(testCandidateConfig, instanceId, request.signal);
    }
  } catch (error) {
    await registry.disposeInstance(instanceId);
    throw error;
  }

  // Tear down the overlay test handle before writing real keyring secrets / priming catalog.
  if (!request.skipTestConnection) {
    await registry.disposeInstance(instanceId);
  }

  const lockOptions =
    registry.keyringStoreOverride !== undefined ? { store: registry.keyringStoreOverride } : {};
  const writtenSlots: string[] = [];
  for (const [slot, trimmed] of trimmedPlaintextSlots) {
    await setProviderCredentialSlotLocked(
      registry.spiritDataDir,
      instanceId,
      slot,
      trimmed,
      lockOptions,
    );
    writtenSlots.push(slot);
  }

  const candidateConfig: ExtensionSpiritConfigFile = {
    ...preConfig,
    providers: [
      ...preConfig.providers.filter((existing) => existing.id !== instanceId),
      candidateEntry,
    ],
  };

  let archive: ProviderModelArchiveRecord | undefined;
  let persistedConfig: ExtensionSpiritConfigFile;
  let persistedEntry: ProviderInstanceConfigEntry;
  try {
    if (request.primeCatalog && contribution.models.catalog) {
      archive = await registry.refreshCatalog(candidateConfig, instanceId, {
        force: true,
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
      });
    }

    const updated = await updateExtensionSpiritConfigLocked(registry.spiritDataDir, (current) => {
      const existingIndex = current.providers.findIndex((existing) => existing.id === instanceId);
      const nextProviders = [...current.providers];
      const existingCurrent = existingIndex >= 0 ? current.providers[existingIndex]! : undefined;
      const finalEntry: ProviderInstanceConfigEntry = existingCurrent
        ? {
            ...candidateEntry,
            ...(request.models === undefined
              ? { models: structuredClone(existingCurrent.models) }
              : {}),
            ...(request.credentialChannels === undefined && existingCurrent.credentials
              ? { credentials: structuredClone(existingCurrent.credentials) }
              : {}),
          }
        : candidateEntry;

      if (existingIndex >= 0) {
        nextProviders[existingIndex] = finalEntry;
      } else {
        nextProviders.push(finalEntry);
      }

      const next: ExtensionSpiritConfigFile = {
        ...current,
        providers: nextProviders,
      };

      if (request.setActiveModel === true) {
        if ((!next.activeModel || isEmptyModelRef(next.activeModel)) && finalEntry.models[0]) {
          next.activeModel = { providerId: finalEntry.id, name: finalEntry.models[0].name };
        }
      } else if (typeof request.setActiveModel === "object") {
        next.activeModel = request.setActiveModel;
      }

      return { next, result: finalEntry };
    });
    persistedConfig = updated.config;
    persistedEntry = updated.result;
  } catch (error) {
    await registry.disposeInstance(instanceId);
    if (isNewInstance && writtenSlots.length > 0) {
      await deleteAllProviderInstanceCredentialsLocked(
        registry.spiritDataDir,
        instanceId,
        writtenSlots,
        lockOptions,
      );
    }
    throw error;
  }

  await registry.disposeInstance(instanceId);

  return {
    instance: persistedEntry,
    config: persistedConfig,
    ...(archive !== undefined ? { archive } : {}),
  };
}

export interface UpdateProviderInstanceRequest {
  instanceId: string;
  label?: string | null;
  enabled?: boolean;
  config?: JsonObject;
  /** Plaintext credential updates; `null` deletes the slot from internal keyring. */
  credentials?: Record<string, string | null>;
  credentialChannels?: Record<string, ProviderCredentialChannel> | null;
  models?: ProviderModelIntentEntry[];
}

export interface UpdateProviderInstanceResult {
  instance: ProviderInstanceConfigEntry;
  config: ExtensionSpiritConfigFile;
  clearedRoles: ProviderRoleRefKey[];
}

function clearDanglingRoleRefs(
  config: ExtensionSpiritConfigFile,
  shouldClear: (ref: ModelRef) => boolean,
): ProviderRoleRefKey[] {
  const cleared: ProviderRoleRefKey[] = [];
  for (const roleKey of ROLE_REF_KEYS) {
    const ref = config[roleKey];
    if (ref && shouldClear(ref)) {
      delete config[roleKey];
      cleared.push(roleKey);
    }
  }
  return cleared;
}

/** Updates an existing provider instance's metadata, config, credentials, or models under lock. */
export async function updateProviderInstance(
  registry: ProviderHostRegistry,
  request: UpdateProviderInstanceRequest,
): Promise<UpdateProviderInstanceResult> {
  const currentBefore = await readExtensionSpiritConfig(registry.spiritDataDir);
  const existingBefore = currentBefore.providers.find((entry) => entry.id === request.instanceId);
  if (!existingBefore) {
    throw new Error(`Provider instance "${request.instanceId}" does not exist.`);
  }

  const ext = await registry.extensionManager.get(existingBefore.extensionId);
  const contribution = ext?.manifest.contributes?.providers?.find(
    (candidate) => candidate.id === existingBefore.provider,
  );

  if (contribution) {
    if (request.config !== undefined) {
      const schemaErrors = validateProviderConfigAgainstSchema(
        contribution.configSchema,
        request.config,
      );
      if (schemaErrors.length > 0) {
        throw new Error(`Invalid provider config: ${schemaErrors.join(" ")}`);
      }
    }
    const slotKeys = [
      ...Object.keys(request.credentials ?? {}),
      ...Object.keys(request.credentialChannels ?? {}),
    ];
    if (slotKeys.length > 0) {
      assertDeclaredCredentialSlots(contribution, slotKeys);
    }
  }

  const lockOptions =
    registry.keyringStoreOverride !== undefined ? { store: registry.keyringStoreOverride } : {};
  if (request.credentials) {
    for (const [slot, value] of Object.entries(request.credentials)) {
      if (value === null || value.trim().length === 0) {
        await deleteProviderCredentialSlotLocked(
          registry.spiritDataDir,
          request.instanceId,
          slot,
          lockOptions,
        );
      } else {
        await setProviderCredentialSlotLocked(
          registry.spiritDataDir,
          request.instanceId,
          slot,
          value.trim(),
          lockOptions,
        );
      }
    }
  }

  const { config: updatedConfig, result } = await updateExtensionSpiritConfigLocked(
    registry.spiritDataDir,
    (current) => {
      const idx = current.providers.findIndex((entry) => entry.id === request.instanceId);
      if (idx < 0) {
        throw new Error(`Provider instance "${request.instanceId}" does not exist.`);
      }
      const prev = current.providers[idx]!;
      const nextEntry: ProviderInstanceConfigEntry = {
        ...prev,
        ...(request.enabled !== undefined ? { enabled: request.enabled } : {}),
        ...(request.config !== undefined ? { config: structuredClone(request.config) } : {}),
        ...(request.models !== undefined ? { models: structuredClone(request.models) } : {}),
      };
      if (request.label === null) {
        delete nextEntry.label;
      } else if (request.label !== undefined) {
        nextEntry.label = request.label;
      }
      if (request.credentialChannels === null) {
        delete nextEntry.credentials;
      } else if (request.credentialChannels !== undefined) {
        if (Object.keys(request.credentialChannels).length === 0) {
          delete nextEntry.credentials;
        } else {
          nextEntry.credentials = structuredClone(request.credentialChannels);
        }
      }

      const nextProviders = [...current.providers];
      nextProviders[idx] = nextEntry;
      const next: ExtensionSpiritConfigFile = {
        ...current,
        providers: nextProviders,
      };
      const remainingModelNames = new Set(nextEntry.models.map((m) => m.name));
      const clearedRoles = clearDanglingRoleRefs(
        next,
        (ref) => ref.providerId === request.instanceId && !remainingModelNames.has(ref.name),
      );
      return { next, result: { instance: nextEntry, clearedRoles } };
    },
  );

  if (
    request.config !== undefined ||
    request.enabled !== undefined ||
    request.credentials !== undefined ||
    request.credentialChannels !== undefined
  ) {
    await registry.disposeInstance(request.instanceId);
  }

  return {
    instance: result.instance,
    config: updatedConfig,
    clearedRoles: result.clearedRoles,
  };
}

export interface RemoveModelFromInstanceRequest {
  instanceId: string;
  modelName: string;
}

export interface RemoveModelFromInstanceResult {
  instance: ProviderInstanceConfigEntry;
  config: ExtensionSpiritConfigFile;
  removed: boolean;
  clearedRoles: ProviderRoleRefKey[];
}

/**
 * Removes one model from a provider instance without deleting the instance itself (0-model
 * instances remain valid and retain their connection & credentials).
 */
export async function removeModelFromInstance(
  registry: ProviderHostRegistry,
  request: RemoveModelFromInstanceRequest,
): Promise<RemoveModelFromInstanceResult> {
  const { config, result } = await updateExtensionSpiritConfigLocked(
    registry.spiritDataDir,
    (current) => {
      const idx = current.providers.findIndex((entry) => entry.id === request.instanceId);
      if (idx < 0) {
        throw new Error(`Provider instance "${request.instanceId}" does not exist.`);
      }
      const prev = current.providers[idx]!;
      const filtered = prev.models.filter((model) => model.name !== request.modelName);
      const removed = filtered.length !== prev.models.length;
      const nextEntry: ProviderInstanceConfigEntry = {
        ...prev,
        models: filtered,
      };
      const nextProviders = [...current.providers];
      nextProviders[idx] = nextEntry;
      const next: ExtensionSpiritConfigFile = {
        ...current,
        providers: nextProviders,
      };
      const clearedRoles = clearDanglingRoleRefs(
        next,
        (ref) => ref.providerId === request.instanceId && ref.name === request.modelName,
      );
      return { next, result: { instance: nextEntry, removed, clearedRoles } };
    },
  );

  return {
    instance: result.instance,
    config,
    removed: result.removed,
    clearedRoles: result.clearedRoles,
  };
}

export interface DisconnectProviderInstanceRequest {
  instanceId: string;
  /** Additional slot names to wipe if the owning extension is no longer installed. */
  extraCredentialSlots?: readonly string[];
}

export interface DisconnectProviderInstanceResult {
  removed: ProviderInstanceConfigEntry;
  config: ExtensionSpiritConfigFile;
  clearedRoles: ProviderRoleRefKey[];
  deletedCredentialSlots: string[];
}

/**
 * Removes a provider instance from `config.json`, disposes any live runtime handle, deletes ALL
 * declared keyring slots (including shards), deletes its model archive, and clears dangling role
 * references.
 */
export async function disconnectProviderInstance(
  registry: ProviderHostRegistry,
  request: DisconnectProviderInstanceRequest,
): Promise<DisconnectProviderInstanceResult> {
  const { config, result } = await updateExtensionSpiritConfigLocked(
    registry.spiritDataDir,
    (current) => {
      const idx = current.providers.findIndex((entry) => entry.id === request.instanceId);
      if (idx < 0) {
        throw new Error(`Provider instance "${request.instanceId}" does not exist.`);
      }
      const removed = current.providers[idx]!;
      const nextProviders = current.providers.filter((entry) => entry.id !== request.instanceId);
      const next: ExtensionSpiritConfigFile = {
        ...current,
        providers: nextProviders,
      };
      const clearedRoles = clearDanglingRoleRefs(
        next,
        (ref) => ref.providerId === request.instanceId,
      );
      return { next, result: { removed, clearedRoles } };
    },
  );

  await registry.disposeInstance(request.instanceId);

  const ext = await registry.extensionManager.get(result.removed.extensionId);
  const contribution = ext?.manifest.contributes?.providers?.find(
    (candidate) => candidate.id === result.removed.provider,
  );
  const slotSet = new Set<string>();
  for (const slot of contribution?.credentialSlots ?? []) {
    slotSet.add(slot.key);
  }
  for (const slot of Object.keys(result.removed.credentials ?? {})) {
    slotSet.add(slot);
  }
  for (const slot of request.extraCredentialSlots ?? []) {
    slotSet.add(slot);
  }
  if (slotSet.size === 0) {
    slotSet.add("apiKey");
  }
  const deletedCredentialSlots = [...slotSet];

  await deleteAllProviderInstanceCredentialsLocked(
    registry.spiritDataDir,
    request.instanceId,
    deletedCredentialSlots,
    registry.keyringStoreOverride !== undefined ? { store: registry.keyringStoreOverride } : {},
  );
  await registry.archive.delete(request.instanceId);

  return {
    removed: result.removed,
    config,
    clearedRoles: result.clearedRoles,
    deletedCredentialSlots,
  };
}

export interface BeginProviderAuthorizationRequest {
  extensionId: string;
  providerId: string;
  instanceId: string;
  config?: JsonObject;
  loopbackAvailable: boolean;
  signal?: AbortSignal;
}

export type AuthorizationSessionStatus = "running" | "completed" | "failed" | "cancelled";

export interface AuthorizationSessionSnapshot {
  sessionId: string;
  extensionId: string;
  providerId: string;
  instanceId: string;
  status: AuthorizationSessionStatus;
  lastStep?: AuthorizationStep;
  configPatch?: JsonObject;
}

interface ActiveAuthorizationSession {
  sessionId: string;
  extensionId: string;
  providerId: string;
  instanceId: string;
  loopbackAvailable: boolean;
  contribution: HostExtensionProviderContribution;
  controller: AbortController;
  unlinkCallerSignal?: () => void;
  iterator: AsyncIterator<AuthorizationStep>;
  status: AuthorizationSessionStatus;
  lastStep?: AuthorizationStep;
  configPatch?: JsonObject;
  finishedAtUnixMs?: number;
}

const DEFAULT_TERMINAL_AUTH_SESSION_TTL_MS = 60_000;

/** Strips plaintext secret values from a completed step while preserving written slot names. */
function redactAuthorizationStep(step: AuthorizationStep): AuthorizationStep {
  if (step.type !== "completed") {
    return step;
  }
  const redactedCredentials: Record<string, string> = {};
  for (const slot of Object.keys(step.credentials)) {
    redactedCredentials[slot] = "";
  }
  return {
    type: "completed",
    ...(step.accountLabel !== undefined ? { accountLabel: step.accountLabel } : {}),
    credentials: redactedCredentials,
    ...(step.configPatch !== undefined ? { configPatch: structuredClone(step.configPatch) } : {}),
  };
}

/**
 * Manages headless `providerImpl.authorize(ctx)` sessions for both Daemon RPC and ACP `--setup`.
 * Enforces `loopbackAvailable` (rejecting loopback-only steps over remote access) and persists
 * completed credentials atomically under the cross-process credential lock.
 */
export class ProviderAuthorizationOrchestrator {
  private readonly registry: ProviderHostRegistry;
  private readonly sessions = new Map<string, ActiveAuthorizationSession>();
  private readonly terminalSessionTtlMs: number;

  constructor(registry: ProviderHostRegistry, options?: { terminalSessionTtlMs?: number }) {
    this.registry = registry;
    this.terminalSessionTtlMs =
      options?.terminalSessionTtlMs ?? DEFAULT_TERMINAL_AUTH_SESSION_TTL_MS;
  }

  /** Starts a headless authorization session and advances to its first step. */
  async begin(
    request: BeginProviderAuthorizationRequest,
  ): Promise<{ sessionId: string; step: AuthorizationStep | undefined }> {
    this.evictExpiredSessions();
    const safeInstanceId = assertSafeInstanceId(request.instanceId);

    const ext = await this.registry.extensionManager.get(request.extensionId);
    if (!ext) {
      throw new ProviderInstanceUnavailableError(
        safeInstanceId,
        "extension-missing",
        `Extension "${request.extensionId}" is not installed.`,
      );
    }
    if (!ext.enabled) {
      throw new ProviderInstanceUnavailableError(
        safeInstanceId,
        "extension-disabled",
        `Extension "${request.extensionId}" is disabled.`,
      );
    }
    const contribution = ext.manifest.contributes?.providers?.find(
      (candidate) => candidate.id === request.providerId,
    );
    if (!contribution) {
      throw new ProviderInstanceUnavailableError(
        safeInstanceId,
        "contribution-missing",
        `Extension "${request.extensionId}" does not contribute provider "${request.providerId}".`,
      );
    }

    const activated = await this.registry.extensionManager.activateProvider({
      extensionId: request.extensionId,
      providerId: request.providerId,
      host: this.registry.extensionHost,
    });
    if (typeof activated.implementation.authorize !== "function") {
      throw new Error(
        `Provider "${request.providerId}" in "${request.extensionId}" does not implement headless authorization.`,
      );
    }

    const controller = new AbortController();
    let unlinkCallerSignal: (() => void) | undefined;
    if (request.signal) {
      if (request.signal.aborted) {
        controller.abort(request.signal.reason);
      } else {
        const onAbort = () => controller.abort(request.signal?.reason);
        request.signal.addEventListener("abort", onAbort, { once: true });
        unlinkCallerSignal = () => request.signal?.removeEventListener("abort", onAbort);
      }
    }

    const authDataDir = path.join(this.registry.spiritDataDir, "provider-auth", safeInstanceId);
    await mkdir(authDataDir, { recursive: true });

    const credentials = this.registry.createScopedCredentialsAccessor(
      { id: safeInstanceId },
      contribution,
    );
    const ctx: ProviderAuthorizationContext = {
      instanceId: safeInstanceId,
      config: structuredClone(request.config ?? {}),
      credentials,
      fetch: this.registry.fetch,
      log: this.registry.log,
      loopbackAvailable: request.loopbackAvailable,
      dataDir: authDataDir,
      signal: controller.signal,
    };

    const sessionId = randomUUID();
    const iterator = activated.implementation.authorize(ctx)[Symbol.asyncIterator]();
    const session: ActiveAuthorizationSession = {
      sessionId,
      extensionId: request.extensionId,
      providerId: request.providerId,
      instanceId: safeInstanceId,
      loopbackAvailable: request.loopbackAvailable,
      contribution,
      controller,
      ...(unlinkCallerSignal ? { unlinkCallerSignal } : {}),
      iterator,
      status: "running",
    };
    this.sessions.set(sessionId, session);

    const step = await this.nextStep(sessionId);
    return { sessionId, step };
  }

  /** Advances the authorization generator by one step, enforcing loopback rules and saving secrets on completion. */
  async nextStep(sessionId: string): Promise<AuthorizationStep | undefined> {
    this.evictExpiredSessions();
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Unknown provider authorization session: ${sessionId}`);
    }
    if (session.status !== "running") {
      return undefined;
    }

    let iteration: IteratorResult<AuthorizationStep>;
    try {
      iteration = await session.iterator.next();
    } catch (error) {
      session.status = "failed";
      session.finishedAtUnixMs = this.registry.now();
      await this.cleanupSession(session);
      throw error;
    }

    if (iteration.done) {
      if (session.status === "running") {
        session.status = "completed";
      }
      session.finishedAtUnixMs = this.registry.now();
      await this.cleanupSession(session);
      return undefined;
    }

    const step = iteration.value;
    if (step.type === "open-url" && step.requiresLoopback && !session.loopbackAvailable) {
      session.status = "failed";
      session.finishedAtUnixMs = this.registry.now();
      await this.cleanupSession(session);
      throw new ProviderLoopbackUnavailableError();
    }

    if (step.type === "completed") {
      try {
        assertDeclaredCredentialSlots(session.contribution, Object.keys(step.credentials));
        const lockOptions =
          this.registry.keyringStoreOverride !== undefined
            ? { store: this.registry.keyringStoreOverride }
            : {};
        for (const [slot, value] of Object.entries(step.credentials)) {
          await setProviderCredentialSlotLocked(
            this.registry.spiritDataDir,
            session.instanceId,
            slot,
            value,
            lockOptions,
          );
        }
        if (step.configPatch) {
          session.configPatch = structuredClone(step.configPatch);
        }
        const redacted = redactAuthorizationStep(step);
        session.lastStep = redacted;
        session.status = "completed";
        session.finishedAtUnixMs = this.registry.now();
        await this.cleanupSession(session);
        return redacted;
      } catch (error) {
        session.status = "failed";
        session.finishedAtUnixMs = this.registry.now();
        await this.cleanupSession(session);
        throw error;
      }
    }

    session.lastStep = step;

    if (step.type === "failed") {
      session.status = "failed";
      session.finishedAtUnixMs = this.registry.now();
      await this.cleanupSession(session);
    }

    return step;
  }

  /** Returns the current non-destructive snapshot of an authorization session. */
  poll(sessionId: string): AuthorizationSessionSnapshot | undefined {
    this.evictExpiredSessions();
    const session = this.sessions.get(sessionId);
    if (!session) {
      return undefined;
    }
    return {
      sessionId: session.sessionId,
      extensionId: session.extensionId,
      providerId: session.providerId,
      instanceId: session.instanceId,
      status: session.status,
      ...(session.lastStep !== undefined ? { lastStep: session.lastStep } : {}),
      ...(session.configPatch !== undefined ? { configPatch: session.configPatch } : {}),
    };
  }

  /** Cancels an active authorization session, aborts its signal, and evicts it. */
  async cancel(sessionId: string): Promise<void> {
    this.evictExpiredSessions();
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    session.status = "cancelled";
    session.finishedAtUnixMs = this.registry.now();
    this.sessions.delete(sessionId);
    await this.cleanupSession(session);
  }

  private evictExpiredSessions(): void {
    const now = this.registry.now();
    for (const [id, session] of this.sessions) {
      if (
        session.finishedAtUnixMs !== undefined &&
        now - session.finishedAtUnixMs >= this.terminalSessionTtlMs
      ) {
        this.sessions.delete(id);
      }
    }
  }

  private async cleanupSession(session: ActiveAuthorizationSession): Promise<void> {
    session.unlinkCallerSignal?.();
    if (!session.controller.signal.aborted) {
      session.controller.abort();
    }
    try {
      await session.iterator.return?.();
    } catch {
      // Ignore teardown errors from an aborted generator.
    }
  }
}
