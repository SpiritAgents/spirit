import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { writeJsonAtomic } from "@spiritagent/config/atomic-file";
import type { KeyringStore } from "@spiritagent/config/credentials";
import { configFilePath } from "@spiritagent/config/data-paths";
import {
  isEmptyModelRef,
  SPIRIT_CONFIG_SCHEMA_VERSION,
  type ModelRef,
} from "@spiritagent/config/schema";
import {
  applyProviderModelPreferencesPatch,
  getProviderModelPreferences,
  validateExtensionProviderConfigShell,
  withProviderModelPreferences,
  type ExtensionSpiritConfigFile,
  type ProviderCredentialChannel,
  type ProviderInstanceConfigEntry,
  type ProviderManualModelEntry,
  type ProviderModelPreferences,
  type ProviderModelPreferencesPatch,
} from "@spiritagent/config/provider-config";
import {
  deleteAllProviderInstanceCredentialsLocked,
  resolveProviderCredentialChannel,
  resolveProviderCredentialSlot,
  updateProviderCredentialSlotLocked,
} from "@spiritagent/config/provider-credentials";
import { withSpiritConfigWriteLock } from "@spiritagent/config/write-lock";
import type { HostExtensionProviderContribution } from "@spiritagent/extensions";
import {
  isConnectFormFieldVisible,
  resolveConnectProviderConfig,
  seedConnectFormVisibleValues,
  validateProviderConfigAgainstSchema,
  validateRequiredProviderConfigField,
  type AuthorizationStep,
  type InstallConfirmation,
  type JsonObject,
  type ProviderAuthorizationContext,
  type ProviderConnectionResult,
} from "@spiritagent/provider";

import { findProviderContribution, resolveProviderContribution } from "./contribution.js";
import { ProviderLoopbackUnavailableError, ProviderModelNotFoundError } from "./errors.js";
import {
  assertSafeInstanceId,
  canonicalJson,
  deepEqualJson,
  computeInstanceConfigHash,
  pickDefaultActiveModelName,
  resolveEffectiveProviderModel,
  resolveEffectiveProviderModels,
  type ProviderModelArchiveRecord,
} from "./profile-archive.js";
import type { ProviderHostRegistry } from "./registry.js";

function normalizeInstanceSlug(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return normalized === "." || normalized === ".." ? "" : normalized;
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
    return assertSafeInstanceId(preferred);
  }
  let suffix = 2;
  while (taken.has(`${preferred}-${suffix}`)) {
    suffix += 1;
  }
  return assertSafeInstanceId(`${preferred}-${suffix}`);
}

export async function readExtensionSpiritConfig(
  spiritDataDir: string,
): Promise<ExtensionSpiritConfigFile> {
  const filePath = configFilePath(spiritDataDir);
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
  const filePath = configFilePath(spiritDataDir);
  return withSpiritConfigWriteLock(spiritDataDir, async () => {
    const current = await readExtensionSpiritConfig(spiritDataDir);
    const { next, result } = mutate(current);
    const validated = validateExtensionProviderConfigShell(next);
    await writeJsonAtomic(filePath, validated);
    return { config: validated, result };
  });
}

type CredentialResolutionTarget =
  | { readonly kind: "existing-instance"; readonly instanceId: string }
  | { readonly kind: "new-instance" };

function resolveSubmittedCredential(
  target: CredentialResolutionTarget,
  slot: string,
  providedValue: string | undefined,
  channel: ProviderCredentialChannel | undefined,
  registry: ProviderHostRegistry,
): string | undefined {
  const provided = providedValue?.trim();
  if (provided) {
    return provided;
  }
  const resolveOptions = {
    ...(registry.envOverride !== undefined ? { env: registry.envOverride } : {}),
    ...(registry.keyringStoreOverride !== undefined
      ? { store: registry.keyringStoreOverride }
      : {}),
  };
  if (target.kind === "existing-instance") {
    return resolveProviderCredentialSlot(target.instanceId, slot, channel, resolveOptions);
  }
  // New instances have no internal keyring entry yet; resolve only explicit channel sources
  // (`value` -> `env` -> external `keyring`) without probing any synthetic keyring account.
  return resolveProviderCredentialChannel(channel, resolveOptions);
}

function validateConnectFormSubmission(
  contribution: HostExtensionProviderContribution,
  config: JsonObject,
  credentials: Readonly<Record<string, string | undefined>>,
  credentialChannels: Readonly<Record<string, ProviderCredentialChannel>> | undefined,
  credentialTarget: CredentialResolutionTarget,
  registry: ProviderHostRegistry,
): string[] {
  const errors: string[] = [];
  const visibleValues = seedConnectFormVisibleValues(contribution.connectForm.fields, config);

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
      const missingError = validateRequiredProviderConfigField(field.key, config[field.key]);
      if (missingError !== undefined) {
        errors.push(missingError);
      }
    } else {
      const resolved = resolveSubmittedCredential(
        credentialTarget,
        field.key,
        credentials[field.key],
        credentialChannels?.[field.key],
        registry,
      );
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

function collectNonEmptyPlaintextCredentials(
  credentials: Readonly<Record<string, string | null | undefined>> | undefined,
): Map<string, string> {
  const result = new Map<string, string>();
  if (!credentials) {
    return result;
  }
  for (const [slot, value] of Object.entries(credentials)) {
    if (typeof value !== "string") {
      continue;
    }
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      result.set(slot, trimmed);
    }
  }
  return result;
}

/**
 * Resolves the persisted per-slot `credentials` channel map for a connect or update request:
 * - Rejects conflicts where the same slot supplies both a non-empty plaintext credential (internal
 *   keyring) and an explicit `credentialChannels[slot]` declaration in the same request.
 * - Starts from `submittedChannels` when provided, or inherits `existingChannels` on reconnect.
 * - Clears any inherited channel on slots receiving a new non-empty plaintext credential so test,
 *   catalog warmup, persistence, and runtime all resolve the newly written internal keyring secret
 *   rather than a higher-precedence inherited `value` / `env` / external `keyring` channel.
 * - Untouched slots (or slots with blank plaintext input) preserve their existing channel.
 */
function resolveEffectiveCredentialChannels(
  existingChannels: Readonly<Record<string, ProviderCredentialChannel>> | undefined,
  submittedChannels: Readonly<Record<string, ProviderCredentialChannel>> | undefined,
  trimmedPlaintextSlots: ReadonlyMap<string, string>,
): Record<string, ProviderCredentialChannel> | undefined {
  if (submittedChannels !== undefined) {
    for (const slot of trimmedPlaintextSlots.keys()) {
      if (Object.prototype.hasOwnProperty.call(submittedChannels, slot)) {
        throw new Error(
          `Credential slot "${slot}" cannot specify both a plaintext credential and an explicit credential channel in the same request.`,
        );
      }
    }
  }

  const next: Record<string, ProviderCredentialChannel> =
    submittedChannels !== undefined
      ? structuredClone(submittedChannels)
      : existingChannels
        ? structuredClone(existingChannels)
        : {};

  for (const slot of trimmedPlaintextSlots.keys()) {
    delete next[slot];
  }

  return Object.keys(next).length > 0 ? next : undefined;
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
  /** Explicit manual model declarations (only allowed when `contribution.models.manual` is true). */
  manualModels?: ProviderManualModelEntry[];
  /** Explicit model ref or `true` to initialize `activeModel` from effective models when unset. */
  setActiveModel?: ModelRef | boolean;
  skipTestConnection?: boolean;
  /**
   * Prime the model profile archive via `refreshCatalog` after connecting.
   * Defaults to `true` for catalog-capable providers (`contribution.models.catalog`).
   */
  primeCatalog?: boolean;
  signal?: AbortSignal;
}

export interface ConnectProviderInstanceResult extends ProviderConnectionResult {
  instance: ProviderInstanceConfigEntry;
  config: ExtensionSpiritConfigFile;
  archive?: ProviderModelArchiveRecord;
}

interface WrittenCredentialSlot {
  readonly slot: string;
  readonly previousValue: string | undefined;
  readonly writtenValue: string | undefined;
}

/**
 * Best-effort compare-and-swap rollback of internal keyring slots mutated by a failed or cancelled
 * operation, ensuring a concurrent writer's newer secret is never clobbered.
 */
async function rollbackWrittenCredentialSlots(
  spiritDataDir: string,
  instanceId: string,
  writtenSlots: readonly WrittenCredentialSlot[],
  lockOptions: { store?: KeyringStore },
): Promise<void> {
  for (const { slot, previousValue, writtenValue } of [...writtenSlots].reverse()) {
    try {
      await updateProviderCredentialSlotLocked(
        spiritDataDir,
        instanceId,
        slot,
        (current) => (current === writtenValue ? previousValue : current),
        lockOptions,
      );
    } catch {
      // Best-effort rollback of remaining slots so the original error is surfaced.
    }
  }
}

export async function connectProviderInstance(
  registry: ProviderHostRegistry,
  request: ConnectProviderInstanceRequest,
): Promise<ConnectProviderInstanceResult> {
  const explicitInstanceId =
    request.instanceId !== undefined ? assertSafeInstanceId(request.instanceId) : undefined;

  const { contribution } = await resolveProviderContribution(registry.extensionManager, {
    extensionId: request.extensionId,
    providerId: request.providerId,
    ...(explicitInstanceId !== undefined ? { instanceId: explicitInstanceId } : {}),
  });

  const acquisition = await registry.instanceReservations.acquireForConnect({
    ...(explicitInstanceId !== undefined ? { instanceId: explicitInstanceId } : {}),
    extensionId: request.extensionId,
    providerId: request.providerId,
    ...(request.requestedSlug !== undefined ? { requestedSlug: request.requestedSlug } : {}),
    loadPersistedConfig: () => readExtensionSpiritConfig(registry.spiritDataDir),
    allocate: allocateInstanceId,
  });

  let committed = false;
  try {
    const preConfig = acquisition.preConfig;
    const existingEntry = acquisition.kind === "reconnect" ? acquisition.existingEntry : undefined;
    const instanceId = acquisition.instanceId;
    const isReconnect = acquisition.kind === "reconnect";

    const plaintextCredentials = request.credentials ?? {};
    assertDeclaredCredentialSlots(contribution, [
      ...Object.keys(plaintextCredentials),
      ...Object.keys(request.credentialChannels ?? {}),
    ]);
    const trimmedPlaintextSlots = collectNonEmptyPlaintextCredentials(plaintextCredentials);
    const effectiveCredentialChannels = resolveEffectiveCredentialChannels(
      existingEntry?.credentials,
      request.credentialChannels,
      trimmedPlaintextSlots,
    );

    const normalizedConfig = resolveConnectProviderConfig(
      contribution.connectForm,
      request.config,
      existingEntry?.config,
    );
    const credentialTarget: CredentialResolutionTarget =
      existingEntry !== undefined || acquisition.kind === "claim-auth"
        ? { kind: "existing-instance", instanceId }
        : { kind: "new-instance" };
    const formErrors = validateConnectFormSubmission(
      contribution,
      normalizedConfig,
      plaintextCredentials,
      effectiveCredentialChannels,
      credentialTarget,
      registry,
    );
    const schemaErrors = validateProviderConfigAgainstSchema(
      contribution.configSchema,
      normalizedConfig,
    );
    const allErrors = [...new Set([...formErrors, ...schemaErrors])];
    if (allErrors.length > 0) {
      throw new Error(`Invalid provider connection settings: ${allErrors.join(" ")}`);
    }

    if (request.manualModels && request.manualModels.length > 0 && !contribution.models.manual) {
      throw new Error(
        `Provider "${contribution.id}" does not support manual models; models are discovered from its catalog.`,
      );
    }

    validateManualModelProtocols(contribution, request.manualModels);

    const candidateEntry: ProviderInstanceConfigEntry = {
      id: instanceId,
      extensionId: request.extensionId,
      provider: request.providerId,
      ...(request.label !== undefined ? { label: request.label } : {}),
      ...(request.enabled !== undefined ? { enabled: request.enabled } : {}),
      config: normalizedConfig,
      ...(effectiveCredentialChannels !== undefined
        ? { credentials: structuredClone(effectiveCredentialChannels) }
        : {}),
      ...(request.manualModels && request.manualModels.length > 0
        ? { manualModels: structuredClone(request.manualModels) }
        : {}),
    };

    // Test connectivity with an in-memory credential overlay so failed reconnects never clobber
    // existing OS keyring secrets.
    const overlayCredentials: Record<string, ProviderCredentialChannel> = {
      ...(effectiveCredentialChannels ? structuredClone(effectiveCredentialChannels) : {}),
    };
    for (const [slot, trimmed] of trimmedPlaintextSlots) {
      overlayCredentials[slot] = { value: trimmed };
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

    let suggestedModels: ProviderConnectionResult["suggestedModels"];
    try {
      if (!request.skipTestConnection) {
        const result = await registry.testInstanceConnection(
          testCandidateConfig,
          instanceId,
          request.signal,
        );
        if (contribution.models.manual) suggestedModels = result?.suggestedModels;
      }
    } catch (error) {
      await registry.disposeInstance(instanceId, { abortInFlight: false });
      throw error;
    }

    // Tear down the overlay test handle before writing real keyring secrets / priming catalog.
    if (!request.skipTestConnection) {
      await registry.disposeInstance(instanceId, { abortInFlight: false });
    }

    const lockOptions =
      registry.keyringStoreOverride !== undefined ? { store: registry.keyringStoreOverride } : {};
    const writtenSlots: WrittenCredentialSlot[] = [];

    const candidateConfig: ExtensionSpiritConfigFile = {
      ...preConfig,
      providers: [
        ...preConfig.providers.filter((existing) => existing.id !== instanceId),
        candidateEntry,
      ],
    };

    const shouldPrimeCatalog = contribution.models.catalog && (request.primeCatalog ?? true);
    let archive: ProviderModelArchiveRecord | undefined;
    let wroteArchive = false;
    let persistedConfig: ExtensionSpiritConfigFile;
    let persistedEntry: ProviderInstanceConfigEntry;
    try {
      for (const [slot, trimmed] of trimmedPlaintextSlots) {
        let previousValue: string | undefined;
        await updateProviderCredentialSlotLocked(
          registry.spiritDataDir,
          instanceId,
          slot,
          (current) => {
            previousValue = current;
            return trimmed;
          },
          lockOptions,
        );
        writtenSlots.push({ slot, previousValue, writtenValue: trimmed });
      }

      if (writtenSlots.length > 0) {
        // Evict any cached live handle (e.g. when skipTestConnection is true) so catalog warmup
        // instantiates with the newly written internal keyring credentials.
        await registry.disposeInstance(instanceId, { abortInFlight: false });
      }

      if (shouldPrimeCatalog) {
        archive = await registry.refreshCatalog(candidateConfig, instanceId, {
          force: true,
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        });
        if (!isReconnect && archive !== undefined) {
          wroteArchive = true;
        }
      } else if (contribution.models.catalog) {
        const fingerprint = registry.computeInstanceCredentialFingerprint(
          candidateEntry,
          contribution,
        );
        archive = await registry.archive.read(
          instanceId,
          fingerprint,
          computeInstanceConfigHash(candidateEntry),
        );
      }

      const providerForSelection =
        request.setActiveModel === true
          ? (await registry.inspectInstance(candidateConfig, instanceId, "en-US"))?.contribution
          : undefined;
      const updated = await updateExtensionSpiritConfigLocked(registry.spiritDataDir, (current) => {
        const existingIndex = current.providers.findIndex((existing) => existing.id === instanceId);
        const nextProviders = [...current.providers];
        const existingCurrent = existingIndex >= 0 ? current.providers[existingIndex]! : undefined;
        if (!isReconnect && existingCurrent !== undefined) {
          throw new Error(
            `Provider instance "${instanceId}" already exists; pass instanceId explicitly to reconnect an existing instance.`,
          );
        }
        if (isReconnect && existingCurrent === undefined) {
          throw new Error(`Provider instance "${instanceId}" no longer exists.`);
        }
        if (
          isReconnect &&
          existingCurrent !== undefined &&
          (existingCurrent.extensionId !== request.extensionId ||
            existingCurrent.provider !== request.providerId)
        ) {
          throw new Error(
            `Provider instance "${instanceId}" belongs to "${existingCurrent.extensionId}/${existingCurrent.provider}", not "${request.extensionId}/${request.providerId}".`,
          );
        }

        const finalCredentialChannels = resolveEffectiveCredentialChannels(
          existingCurrent?.credentials,
          request.credentialChannels,
          trimmedPlaintextSlots,
        );
        const finalManualModels =
          request.manualModels !== undefined
            ? request.manualModels.length > 0
              ? structuredClone(request.manualModels)
              : undefined
            : existingCurrent?.manualModels
              ? structuredClone(existingCurrent.manualModels)
              : undefined;
        const finalPreferences = existingCurrent?.modelPreferences
          ? structuredClone(existingCurrent.modelPreferences)
          : undefined;

        const finalEntry: ProviderInstanceConfigEntry = existingCurrent
          ? {
              ...candidateEntry,
              config: resolveConnectProviderConfig(
                contribution.connectForm,
                request.config,
                existingCurrent.config,
              ),
            }
          : { ...candidateEntry };
        if (finalManualModels !== undefined && finalManualModels.length > 0) {
          finalEntry.manualModels = finalManualModels;
        } else {
          delete finalEntry.manualModels;
        }
        if (finalPreferences !== undefined && Object.keys(finalPreferences).length > 0) {
          finalEntry.modelPreferences = finalPreferences;
        } else {
          delete finalEntry.modelPreferences;
        }
        if (finalCredentialChannels !== undefined) {
          finalEntry.credentials = finalCredentialChannels;
        } else {
          delete finalEntry.credentials;
        }

        if (existingIndex >= 0) {
          nextProviders[existingIndex] = finalEntry;
        } else {
          nextProviders.push(finalEntry);
        }

        const next: ExtensionSpiritConfigFile = {
          ...current,
          providers: nextProviders,
        };

        if (providerForSelection && finalEntry.enabled !== false) {
          if (!next.activeModel || isEmptyModelRef(next.activeModel)) {
            const effectiveModels = resolveEffectiveProviderModels({
              entry: finalEntry,
              ...(archive !== undefined ? { archiveRecord: archive } : {}),
              supportsCatalog: contribution.models.catalog,
            });
            const picked = pickDefaultActiveModelName(effectiveModels, providerForSelection);
            if (picked !== undefined) {
              next.activeModel = { providerId: finalEntry.id, name: picked };
            }
          }
        } else if (typeof request.setActiveModel === "object") {
          next.activeModel = request.setActiveModel;
        }

        return { next, result: finalEntry };
      });
      persistedConfig = updated.config;
      persistedEntry = updated.result;
      committed = true;
    } catch (error) {
      await registry.disposeInstance(instanceId, { abortInFlight: false });
      await rollbackWrittenCredentialSlots(
        registry.spiritDataDir,
        instanceId,
        writtenSlots,
        lockOptions,
      );
      if (wroteArchive) {
        try {
          await registry.deleteInstanceArchive(instanceId);
        } catch {
          // Best-effort archive cleanup so the original error is surfaced.
        }
      }
      throw error;
    }

    await registry.disposeInstance(instanceId, { abortInFlight: false });
    if (
      isReconnect &&
      !shouldPrimeCatalog &&
      existingEntry !== undefined &&
      canonicalJson(existingEntry.config) !== canonicalJson(persistedEntry.config)
    ) {
      await registry.deleteInstanceArchive(instanceId);
    }

    return {
      instance: persistedEntry,
      config: persistedConfig,
      ...(suggestedModels?.length ? { suggestedModels } : {}),
      ...(archive !== undefined ? { archive } : {}),
    };
  } finally {
    if (acquisition.kind === "new-connect") {
      registry.instanceReservations.release(acquisition.instanceId, acquisition.reservationToken);
    } else if (acquisition.kind === "claim-auth") {
      registry.instanceReservations.releaseConnectClaim(
        acquisition.instanceId,
        acquisition.authToken,
        acquisition.connectToken,
        committed,
      );
    }
  }
}

export interface UpdateProviderInstanceRequest {
  instanceId: string;
  label?: string | null;
  enabled?: boolean;
  config?: JsonObject;
  /** Plaintext credential updates; `null` deletes the slot from internal keyring. */
  credentials?: Record<string, string | null>;
  credentialChannels?: Record<string, ProviderCredentialChannel> | null;
  /** Replaces explicit `manualModels`; `null` or `[]` clears all manual models. */
  manualModels?: ProviderManualModelEntry[] | null;
  expectedManualModels?: ProviderManualModelEntry[];
}

export interface UpdateProviderInstanceResult {
  instance: ProviderInstanceConfigEntry;
  config: ExtensionSpiritConfigFile;
  activeModelCleared: boolean;
}

function clearActiveModelIf(
  config: ExtensionSpiritConfigFile,
  shouldClear: (ref: ModelRef) => boolean,
): boolean {
  if (!config.activeModel || !shouldClear(config.activeModel)) return false;
  delete config.activeModel;
  return true;
}

/** Updates an existing provider instance's metadata, config, credentials, or manualModels under lock. */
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
  const contribution = findProviderContribution(ext, existingBefore.provider);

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
    if (
      request.manualModels !== undefined &&
      request.manualModels !== null &&
      request.manualModels.length > 0 &&
      !contribution.models.manual
    ) {
      throw new Error(
        `Provider "${contribution.id}" does not support manual models; models are discovered from its catalog.`,
      );
    }
    validateManualModelProtocols(contribution, request.manualModels);
    const slotKeys = [
      ...Object.keys(request.credentials ?? {}),
      ...Object.keys(request.credentialChannels ?? {}),
    ];
    if (slotKeys.length > 0) {
      assertDeclaredCredentialSlots(contribution, slotKeys);
    }
  }

  const trimmedPlaintextSlots = collectNonEmptyPlaintextCredentials(request.credentials);
  if (request.credentialChannels !== null) {
    resolveEffectiveCredentialChannels(
      existingBefore.credentials,
      request.credentialChannels,
      trimmedPlaintextSlots,
    );
  }

  const lockOptions =
    registry.keyringStoreOverride !== undefined ? { store: registry.keyringStoreOverride } : {};
  const writtenSlots: WrittenCredentialSlot[] = [];
  let updatedConfig: ExtensionSpiritConfigFile;
  let result: {
    instance: ProviderInstanceConfigEntry;
    activeModelCleared: boolean;
    configChanged: boolean;
  };
  try {
    if (request.credentials) {
      for (const [slot, value] of Object.entries(request.credentials)) {
        const nextValue = value === null || value.trim().length === 0 ? undefined : value.trim();
        let previousValue: string | undefined;
        await updateProviderCredentialSlotLocked(
          registry.spiritDataDir,
          request.instanceId,
          slot,
          (current) => {
            previousValue = current;
            return nextValue;
          },
          lockOptions,
        );
        writtenSlots.push({ slot, previousValue, writtenValue: nextValue });
      }
    }

    const catalogModelNames = new Set<string>();
    if (request.manualModels !== undefined && contribution?.models.catalog) {
      const targetEntry =
        request.config !== undefined
          ? { ...existingBefore, config: request.config }
          : existingBefore;
      const fingerprint = registry.computeInstanceCredentialFingerprint(targetEntry, contribution);
      const archiveRecord = await registry.archive.read(
        request.instanceId,
        fingerprint,
        computeInstanceConfigHash(targetEntry),
      );
      for (const model of archiveRecord?.models ?? []) {
        catalogModelNames.add(model.name);
      }
    }

    const updated = await updateExtensionSpiritConfigLocked(registry.spiritDataDir, (current) => {
      const idx = current.providers.findIndex((entry) => entry.id === request.instanceId);
      if (idx < 0) {
        throw new Error(`Provider instance "${request.instanceId}" does not exist.`);
      }
      const prev = current.providers[idx]!;
      if (
        request.expectedManualModels !== undefined &&
        !deepEqualJson(prev.manualModels ?? [], request.expectedManualModels)
      ) {
        throw new Error(
          "The model list has changed. Reopen the model configuration and try again.",
        );
      }
      const nextEntry: ProviderInstanceConfigEntry = {
        ...prev,
        ...(request.enabled !== undefined ? { enabled: request.enabled } : {}),
        ...(request.config !== undefined ? { config: structuredClone(request.config) } : {}),
      };
      if (request.manualModels === null) {
        delete nextEntry.manualModels;
      } else if (request.manualModels !== undefined) {
        if (request.manualModels.length > 0) {
          nextEntry.manualModels = structuredClone(request.manualModels);
        } else {
          delete nextEntry.manualModels;
        }
      }
      if (request.label === null) {
        delete nextEntry.label;
      } else if (request.label !== undefined) {
        nextEntry.label = request.label;
      }
      if (request.credentialChannels === null) {
        delete nextEntry.credentials;
      } else {
        const resolvedChannels = resolveEffectiveCredentialChannels(
          prev.credentials,
          request.credentialChannels,
          trimmedPlaintextSlots,
        );
        if (resolvedChannels !== undefined) {
          nextEntry.credentials = resolvedChannels;
        } else {
          delete nextEntry.credentials;
        }
      }

      const nextProviders = [...current.providers];
      nextProviders[idx] = nextEntry;
      const next: ExtensionSpiritConfigFile = {
        ...current,
        providers: nextProviders,
      };
      let activeModelCleared = false;
      if (request.manualModels !== undefined) {
        const prevManualNames = new Set((prev.manualModels ?? []).map((m) => m.name));
        const nextManualNames = new Set((nextEntry.manualModels ?? []).map((m) => m.name));
        activeModelCleared = clearActiveModelIf(
          next,
          (ref) =>
            ref.providerId === request.instanceId &&
            prevManualNames.has(ref.name) &&
            !nextManualNames.has(ref.name) &&
            !catalogModelNames.has(ref.name),
        );
      }
      const configChanged =
        request.config !== undefined &&
        canonicalJson(prev.config) !== canonicalJson(nextEntry.config);
      return { next, result: { instance: nextEntry, activeModelCleared, configChanged } };
    });
    updatedConfig = updated.config;
    result = updated.result;
  } catch (error) {
    await rollbackWrittenCredentialSlots(
      registry.spiritDataDir,
      request.instanceId,
      writtenSlots,
      lockOptions,
    );
    throw error;
  }

  if (
    request.config !== undefined ||
    request.enabled !== undefined ||
    request.credentials !== undefined ||
    request.credentialChannels !== undefined
  ) {
    await registry.disposeInstance(request.instanceId, {
      abortInFlight: request.enabled === false,
    });
    if (result.configChanged) {
      await registry.deleteInstanceArchive(request.instanceId);
    }
  }

  return {
    instance: result.instance,
    config: updatedConfig,
    activeModelCleared: result.activeModelCleared,
  };
}

function validateManualModelProtocols(
  contribution: HostExtensionProviderContribution,
  models: readonly ProviderManualModelEntry[] | null | undefined,
) {
  if (!models?.length) return;
  const { fields, modelProtocolField } = contribution.connectForm;
  const options = fields.find((field) => field.key === modelProtocolField)?.options;
  for (const model of models) {
    if (model.protocol === undefined) continue;
    const option = options?.find((item) => item.value === model.protocol);
    if (!option) {
      throw new Error(`Unsupported protocol for manual model "${model.name}".`);
    }
    const { efforts, thinking } = option.modelControls ?? {};
    if (
      efforts &&
      model.profile?.effort?.values.some((value) => value !== "default" && !efforts.includes(value))
    ) {
      throw new Error(
        `Unsupported effort for manual model "${model.name}" on protocol "${model.protocol}".`,
      );
    }
    if (thinking === "effort" && model.profile?.thinking !== undefined) {
      throw new Error(`Protocol "${model.protocol}" controls thinking through effort.`);
    }
  }
}

export interface AddManualModelsToInstanceRequest {
  instanceId: string;
  models: ProviderManualModelEntry[];
  setActiveModel?: ModelRef | boolean;
}

export interface AddManualModelsToInstanceResult {
  instance: ProviderInstanceConfigEntry;
  config: ExtensionSpiritConfigFile;
  added: string[];
}

/**
 * Adds explicit manual model declarations to a provider instance whose contribution supports
 * `models.manual`. Catalog-only providers reject manual model additions.
 */
export async function addManualModelsToInstance(
  registry: ProviderHostRegistry,
  request: AddManualModelsToInstanceRequest,
): Promise<AddManualModelsToInstanceResult> {
  const currentBefore = await readExtensionSpiritConfig(registry.spiritDataDir);
  const existingBefore = currentBefore.providers.find((entry) => entry.id === request.instanceId);
  if (!existingBefore) {
    throw new Error(`Provider instance "${request.instanceId}" does not exist.`);
  }
  const ext = await registry.extensionManager.get(existingBefore.extensionId);
  const contribution = findProviderContribution(ext, existingBefore.provider);
  if (contribution && !contribution.models.manual) {
    throw new Error(
      `Provider "${contribution.id}" does not support manual models; models are discovered from its catalog.`,
    );
  }

  if (contribution) validateManualModelProtocols(contribution, request.models);

  const providerForSelection =
    request.setActiveModel === true && ext?.enabled
      ? (await registry.inspectInstance(currentBefore, request.instanceId, "en-US"))?.contribution
      : undefined;
  const { config, result } = await updateExtensionSpiritConfigLocked(
    registry.spiritDataDir,
    (current) => {
      const idx = current.providers.findIndex((entry) => entry.id === request.instanceId);
      if (idx < 0) {
        throw new Error(`Provider instance "${request.instanceId}" does not exist.`);
      }
      const prev = current.providers[idx]!;
      const existingNames = new Set((prev.manualModels ?? []).map((m) => m.name));
      const nextManualModels: ProviderManualModelEntry[] = structuredClone(prev.manualModels ?? []);
      const added: string[] = [];

      for (const model of request.models) {
        const name = typeof model?.name === "string" ? model.name.trim() : "";
        if (!name || existingNames.has(name)) {
          continue;
        }
        existingNames.add(name);
        nextManualModels.push({
          name,
          ...(model.protocol !== undefined ? { protocol: model.protocol } : {}),
          ...(model.metadata ? { metadata: structuredClone(model.metadata) } : {}),
          ...(model.profile !== undefined && Object.keys(model.profile).length > 0
            ? { profile: structuredClone(model.profile) }
            : {}),
        });
        added.push(name);
      }

      const nextEntry: ProviderInstanceConfigEntry = {
        ...prev,
        ...(nextManualModels.length > 0 ? { manualModels: nextManualModels } : {}),
      };
      if (nextManualModels.length === 0) {
        delete nextEntry.manualModels;
      }

      const nextProviders = [...current.providers];
      nextProviders[idx] = nextEntry;
      const next: ExtensionSpiritConfigFile = {
        ...current,
        providers: nextProviders,
      };

      if (providerForSelection && nextEntry.enabled !== false) {
        if (!next.activeModel || isEmptyModelRef(next.activeModel)) {
          const candidates = resolveEffectiveProviderModels({ entry: nextEntry });
          const pickedName = pickDefaultActiveModelName(candidates, providerForSelection);
          if (pickedName !== undefined) {
            next.activeModel = { providerId: request.instanceId, name: pickedName };
          }
        }
      } else if (typeof request.setActiveModel === "object") {
        next.activeModel = request.setActiveModel;
      }

      return { next, result: { instance: nextEntry, added } };
    },
  );

  return {
    instance: result.instance,
    config,
    added: result.added,
  };
}

export interface RemoveManualModelFromInstanceRequest {
  instanceId: string;
  modelName: string;
}

export interface RemoveManualModelFromInstanceResult {
  instance: ProviderInstanceConfigEntry;
  config: ExtensionSpiritConfigFile;
  removed: boolean;
  activeModelCleared: boolean;
}

/**
 * Removes one explicit manual model declaration from a provider instance without deleting the
 * instance itself. Catalog-only models cannot be removed or hidden through this command.
 * The active model is cleared only when the removed manual model is absent from the
 * instance's valid catalog archive.
 */
export async function removeManualModelFromInstance(
  registry: ProviderHostRegistry,
  request: RemoveManualModelFromInstanceRequest,
): Promise<RemoveManualModelFromInstanceResult> {
  const currentBefore = await readExtensionSpiritConfig(registry.spiritDataDir);
  const existingBefore = currentBefore.providers.find((entry) => entry.id === request.instanceId);
  if (!existingBefore) {
    throw new Error(`Provider instance "${request.instanceId}" does not exist.`);
  }
  const ext = await registry.extensionManager.get(existingBefore.extensionId);
  const contribution = findProviderContribution(ext, existingBefore.provider);
  let inCatalog = false;
  if (contribution?.models.catalog) {
    const fingerprint = registry.computeInstanceCredentialFingerprint(existingBefore, contribution);
    const archiveRecord = await registry.archive.read(
      request.instanceId,
      fingerprint,
      computeInstanceConfigHash(existingBefore),
    );
    inCatalog =
      archiveRecord?.models.some((candidate) => candidate.name === request.modelName) === true;
  }

  const { config, result } = await updateExtensionSpiritConfigLocked(
    registry.spiritDataDir,
    (current) => {
      const idx = current.providers.findIndex((entry) => entry.id === request.instanceId);
      if (idx < 0) {
        throw new Error(`Provider instance "${request.instanceId}" does not exist.`);
      }
      const prev = current.providers[idx]!;
      const prevManual = prev.manualModels ?? [];
      const filtered = prevManual.filter((model) => model.name !== request.modelName);
      const removed = filtered.length !== prevManual.length;
      if (!removed && inCatalog) {
        throw new Error(
          `Model "${request.modelName}" is provided by the provider catalog and cannot be removed.`,
        );
      }

      const nextEntry: ProviderInstanceConfigEntry = { ...prev };
      if (filtered.length > 0) {
        nextEntry.manualModels = filtered;
      } else {
        delete nextEntry.manualModels;
      }
      const nextProviders = [...current.providers];
      nextProviders[idx] = nextEntry;
      const next: ExtensionSpiritConfigFile = {
        ...current,
        providers: nextProviders,
      };
      const activeModelCleared =
        removed &&
        !inCatalog &&
        clearActiveModelIf(
          next,
          (ref) => ref.providerId === request.instanceId && ref.name === request.modelName,
        );
      return { next, result: { instance: nextEntry, removed, activeModelCleared } };
    },
  );

  return {
    instance: result.instance,
    config,
    removed: result.removed,
    activeModelCleared: result.activeModelCleared,
  };
}

export interface UpdateModelPreferencesOnInstanceRequest {
  instanceId: string;
  modelName: string;
  patch: ProviderModelPreferencesPatch;
}

export interface UpdateModelPreferencesOnInstanceResult {
  instance: ProviderInstanceConfigEntry;
  config: ExtensionSpiritConfigFile;
  modelName: string;
  preferences?: ProviderModelPreferences;
}

function patchSetsNonNullField(patch: ProviderModelPreferencesPatch): boolean {
  for (const key of ["effort", "thinkingEnabled", "serviceTier", "mode", "profile"] as const) {
    const value = patch[key];
    if (value !== undefined && value !== null) {
      return true;
    }
  }
  return false;
}

/**
 * Applies a field-level preference patch for one model under `providers[].modelPreferences`.
 * Supports first-time writes for catalog models with zero prior config, clears fields on `null`,
 * and removes empty entries and empty `modelPreferences` maps automatically.
 */
export async function updateModelPreferencesOnInstance(
  registry: ProviderHostRegistry,
  request: UpdateModelPreferencesOnInstanceRequest,
): Promise<UpdateModelPreferencesOnInstanceResult> {
  const currentBefore = await readExtensionSpiritConfig(registry.spiritDataDir);
  const existingBefore = currentBefore.providers.find((entry) => entry.id === request.instanceId);
  if (!existingBefore) {
    throw new Error(`Provider instance "${request.instanceId}" does not exist.`);
  }
  const ext = await registry.extensionManager.get(existingBefore.extensionId);
  const contribution = findProviderContribution(ext, existingBefore.provider);
  const supportsCatalog = contribution?.models.catalog === true;
  if (
    contribution?.capabilities.includes("harness") &&
    (request.patch.mode != null || request.patch.profile?.modes != null)
  ) {
    throw new Error("Session permission modes are managed by Spirit.");
  }
  const fingerprint = contribution
    ? registry.computeInstanceCredentialFingerprint(existingBefore, contribution)
    : undefined;
  const archiveRecord = supportsCatalog
    ? await registry.archive.read(
        request.instanceId,
        fingerprint,
        computeInstanceConfigHash(existingBefore),
      )
    : undefined;

  const { config, result } = await updateExtensionSpiritConfigLocked(
    registry.spiritDataDir,
    (current) => {
      const idx = current.providers.findIndex((entry) => entry.id === request.instanceId);
      if (idx < 0) {
        throw new Error(`Provider instance "${request.instanceId}" does not exist.`);
      }
      const prev = current.providers[idx]!;
      const existingPrefs = getProviderModelPreferences(prev, request.modelName);
      const effectiveModel = resolveEffectiveProviderModel(
        {
          entry: prev,
          ...(archiveRecord !== undefined ? { archiveRecord } : {}),
          supportsCatalog,
        },
        request.modelName,
      );
      if (
        !effectiveModel &&
        (patchSetsNonNullField(request.patch) || existingPrefs === undefined)
      ) {
        throw new ProviderModelNotFoundError(request.instanceId, request.modelName);
      }

      const nextPrefs = applyProviderModelPreferencesPatch(
        existingPrefs,
        request.patch,
        "provider.models.updatePreferences.patch",
      );
      const nextMap = withProviderModelPreferences(
        prev.modelPreferences,
        request.modelName,
        nextPrefs,
      );
      const nextEntry: ProviderInstanceConfigEntry = { ...prev };
      if (nextMap !== undefined) {
        nextEntry.modelPreferences = nextMap;
      } else {
        delete nextEntry.modelPreferences;
      }
      const nextProviders = [...current.providers];
      nextProviders[idx] = nextEntry;
      return {
        next: {
          ...current,
          providers: nextProviders,
        },
        result: { instance: nextEntry, preferences: nextPrefs },
      };
    },
  );

  return {
    instance: result.instance,
    config,
    modelName: request.modelName,
    ...(result.preferences !== undefined ? { preferences: result.preferences } : {}),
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
  activeModelCleared: boolean;
  deletedCredentialSlots: string[];
}

/**
 * Removes a provider instance from `config.json`, disposes any live runtime handle, deletes ALL
 * declared keyring slots (including shards), deletes its model archive, and clears the active model
 * if it belongs to that instance.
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
      const activeModelCleared = clearActiveModelIf(
        next,
        (ref) => ref.providerId === request.instanceId,
      );
      return { next, result: { removed, activeModelCleared } };
    },
  );

  await registry.disposeInstance(request.instanceId);

  const ext = await registry.extensionManager.get(result.removed.extensionId);
  const contribution = findProviderContribution(ext, result.removed.provider);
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
  await registry.deleteInstanceArchive(request.instanceId);

  return {
    removed: result.removed,
    config,
    activeModelCleared: result.activeModelCleared,
    deletedCredentialSlots,
  };
}

export interface BeginProviderAuthorizationRequest {
  extensionId: string;
  providerId: string;
  /** Existing instance ID to re-authorize, or omit to atomically reserve a fresh instance ID. */
  instanceId?: string;
  /** Optional preferred kebab-case slug when allocating a new instance ID. */
  requestedSlug?: string;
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
  readonly isExistingInstance: boolean;
  reservationToken?: string;
  writtenSlots: WrittenCredentialSlot[];
  activeStepPromise?: Promise<AuthorizationStep | undefined>;
  codeInput: { value?: string };
  inputTimeout?: NodeJS.Timeout;
  loopbackAvailable: boolean;
  contribution: HostExtensionProviderContribution;
  controller: AbortController;
  unlinkCallerSignal?: () => void;
  iterator: AsyncIterator<AuthorizationStep, void, InstallConfirmation | undefined>;
  status: AuthorizationSessionStatus;
  lastStep?: AuthorizationStep;
  configPatch?: JsonObject;
  finishedAtUnixMs?: number;
}

class AuthorizationSessionCancelledError extends Error {
  constructor() {
    super("Authorization session was cancelled.");
    this.name = "AuthorizationSessionCancelledError";
  }
}

const DEFAULT_TERMINAL_AUTH_SESSION_TTL_MS = 60_000;
const AUTHORIZATION_INPUT_TIMEOUT_MS = 10 * 60_000;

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

  async begin(
    request: BeginProviderAuthorizationRequest,
  ): Promise<{ sessionId: string; instanceId: string; step: AuthorizationStep | undefined }> {
    this.evictExpiredSessions();
    const explicitInstanceId =
      request.instanceId !== undefined ? assertSafeInstanceId(request.instanceId) : undefined;

    const { contribution } = await resolveProviderContribution(this.registry.extensionManager, {
      extensionId: request.extensionId,
      providerId: request.providerId,
      ...(explicitInstanceId !== undefined ? { instanceId: explicitInstanceId } : {}),
    });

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

    const acquisition = await this.registry.instanceReservations.acquireForAuth({
      ...(explicitInstanceId !== undefined ? { instanceId: explicitInstanceId } : {}),
      extensionId: request.extensionId,
      providerId: request.providerId,
      ...(request.requestedSlug !== undefined ? { requestedSlug: request.requestedSlug } : {}),
      loadPersistedConfig: () => readExtensionSpiritConfig(this.registry.spiritDataDir),
      allocate: allocateInstanceId,
    });
    const safeInstanceId = acquisition.instanceId;
    const reservationToken =
      acquisition.kind === "reserved" ? acquisition.reservationToken : undefined;

    const controller = new AbortController();
    let unlinkCallerSignal: (() => void) | undefined;
    let sessionRegistered = false;
    try {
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
      const resolvedAuthConfig = resolveConnectProviderConfig(
        contribution.connectForm,
        request.config,
        acquisition.kind === "existing" ? acquisition.existingEntry.config : undefined,
      );
      // The reply exists only during the next generator step, outside config and snapshots.
      const codeInput: ActiveAuthorizationSession["codeInput"] = {};
      const ctx: ProviderAuthorizationContext = {
        async requestAuthorizationCode(signal) {
          controller.signal.throwIfAborted();
          signal?.throwIfAborted();
          const value = codeInput.value;
          delete codeInput.value;
          if (!value) throw new Error("No pending authorization code.");
          return value;
        },
        instanceId: safeInstanceId,
        config: resolvedAuthConfig,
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
        isExistingInstance: acquisition.kind === "existing",
        ...(reservationToken !== undefined ? { reservationToken } : {}),
        writtenSlots: [],
        codeInput,
        loopbackAvailable: request.loopbackAvailable,
        contribution,
        controller,
        ...(unlinkCallerSignal ? { unlinkCallerSignal } : {}),
        iterator,
        status: "running",
      };
      this.sessions.set(sessionId, session);
      sessionRegistered = true;

      const step = await this.nextStep(sessionId);
      return { sessionId, instanceId: safeInstanceId, step };
    } catch (error) {
      if (!sessionRegistered) {
        unlinkCallerSignal?.();
        if (!controller.signal.aborted) {
          controller.abort();
        }
        if (reservationToken !== undefined) {
          this.registry.instanceReservations.release(safeInstanceId, reservationToken);
        }
      }
      throw error;
    }
  }

  /** Polls cannot advance a prompt that needs an explicit reply, even if advance is true. */
  async nextStep(
    sessionId: string,
    reply?: { authorizationCode: string } | InstallConfirmation,
  ): Promise<AuthorizationStep | undefined> {
    this.evictExpiredSessions();
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Unknown provider authorization session: ${sessionId}`);
    }
    const step = session.lastStep;
    if (reply) {
      if (session.status !== "running" || session.activeStepPromise) {
        throw new Error("This session is not waiting for input.");
      }
      if ("confirmInstall" in reply) {
        if (
          step?.type !== "install-required" ||
          !reply.confirmInstall ||
          reply.confirmInstall !== step.requestId
        ) {
          throw new Error("This session is not waiting for that installation confirmation.");
        }
      } else {
        if (step?.type !== "authorization-code") {
          throw new Error("This session is not waiting for an authorization code.");
        }
        if (!reply.authorizationCode.trim() || /[\r\n\0]/.test(reply.authorizationCode)) {
          throw new Error("Expected a single-line authorization code.");
        }
        session.codeInput.value = reply.authorizationCode.trim();
      }
    } else {
      if (session.status !== "running") return undefined;
      if (session.activeStepPromise) return session.activeStepPromise;
      if (step?.type === "authorization-code" || step?.type === "install-required") return step;
    }
    clearTimeout(session.inputTimeout);
    delete session.inputTimeout;
    const stepPromise = this.advanceSessionStep(
      session,
      reply && "confirmInstall" in reply ? reply : undefined,
    );
    session.activeStepPromise = stepPromise;
    try {
      return await stepPromise;
    } finally {
      if (session.activeStepPromise === stepPromise) {
        delete session.activeStepPromise;
        delete session.codeInput.value;
      }
    }
  }

  private async advanceSessionStep(
    session: ActiveAuthorizationSession,
    confirmation?: InstallConfirmation,
  ): Promise<AuthorizationStep | undefined> {
    let iteration: IteratorResult<AuthorizationStep, void>;
    try {
      iteration = await session.iterator.next(confirmation);
    } catch (error) {
      if (session.status !== "running") {
        return undefined;
      }
      session.status = "failed";
      session.finishedAtUnixMs = this.registry.now();
      this.releaseSessionReservation(session);
      await this.cleanupSession(session);
      throw error;
    }

    if (session.status !== "running") {
      return undefined;
    }

    if (iteration.done) {
      session.status = "completed";
      session.finishedAtUnixMs = this.registry.now();
      this.armSessionReservationExpiry(session);
      await this.cleanupSession(session);
      return undefined;
    }

    const step = iteration.value;
    if (step.type === "open-url" && step.requiresLoopback && !session.loopbackAvailable) {
      session.status = "failed";
      session.finishedAtUnixMs = this.registry.now();
      this.releaseSessionReservation(session);
      await this.cleanupSession(session);
      throw new ProviderLoopbackUnavailableError();
    }

    if (step.type === "completed") {
      const lockOptions =
        this.registry.keyringStoreOverride !== undefined
          ? { store: this.registry.keyringStoreOverride }
          : {};
      const writtenDuringStep: WrittenCredentialSlot[] = [];
      try {
        assertDeclaredCredentialSlots(session.contribution, Object.keys(step.credentials));
        for (const [slot, value] of Object.entries(step.credentials)) {
          if (session.status !== "running") {
            await rollbackWrittenCredentialSlots(
              this.registry.spiritDataDir,
              session.instanceId,
              writtenDuringStep,
              lockOptions,
            );
            return undefined;
          }
          let previousValue: string | undefined;
          await updateProviderCredentialSlotLocked(
            this.registry.spiritDataDir,
            session.instanceId,
            slot,
            (current) => {
              previousValue = current;
              return value;
            },
            lockOptions,
          );
          writtenDuringStep.push({ slot, previousValue, writtenValue: value });
          if (session.status !== "running") {
            await rollbackWrittenCredentialSlots(
              this.registry.spiritDataDir,
              session.instanceId,
              writtenDuringStep,
              lockOptions,
            );
            return undefined;
          }
        }
        if (session.isExistingInstance && writtenDuringStep.length > 0) {
          const writtenSlotKeys = new Set(writtenDuringStep.map((item) => item.slot));
          await updateExtensionSpiritConfigLocked(this.registry.spiritDataDir, (current) => {
            if (session.status !== "running") {
              throw new AuthorizationSessionCancelledError();
            }
            const idx = current.providers.findIndex((entry) => entry.id === session.instanceId);
            if (idx < 0) {
              return { next: current, result: undefined };
            }
            const prev = current.providers[idx]!;
            if (!prev.credentials) {
              return { next: current, result: undefined };
            }
            const nextCredentials: Record<string, ProviderCredentialChannel> = {};
            let changed = false;
            for (const [slot, channel] of Object.entries(prev.credentials)) {
              if (writtenSlotKeys.has(slot)) {
                changed = true;
                continue;
              }
              nextCredentials[slot] = structuredClone(channel);
            }
            if (!changed) {
              return { next: current, result: undefined };
            }
            const nextEntry: ProviderInstanceConfigEntry = { ...prev };
            if (Object.keys(nextCredentials).length > 0) {
              nextEntry.credentials = nextCredentials;
            } else {
              delete nextEntry.credentials;
            }
            const nextProviders = [...current.providers];
            nextProviders[idx] = nextEntry;
            return { next: { ...current, providers: nextProviders }, result: undefined };
          });
          await this.registry.disposeInstance(session.instanceId, { abortInFlight: false });
        }
        if (session.status !== "running") {
          if (!session.isExistingInstance) {
            await rollbackWrittenCredentialSlots(
              this.registry.spiritDataDir,
              session.instanceId,
              writtenDuringStep,
              lockOptions,
            );
          }
          return undefined;
        }
        session.writtenSlots.push(...writtenDuringStep);
        if (step.configPatch) {
          session.configPatch = structuredClone(step.configPatch);
        }
        const redacted = redactAuthorizationStep(step);
        session.lastStep = redacted;
        session.status = "completed";
        session.finishedAtUnixMs = this.registry.now();
        this.armSessionReservationExpiry(session);
        await this.cleanupSession(session);
        if (session.status !== "completed") {
          return undefined;
        }
        return redacted;
      } catch (error) {
        await rollbackWrittenCredentialSlots(
          this.registry.spiritDataDir,
          session.instanceId,
          writtenDuringStep,
          lockOptions,
        );
        if (error instanceof AuthorizationSessionCancelledError) {
          await this.cleanupSession(session);
          return undefined;
        }
        if (session.status === "running") {
          session.status = "failed";
          session.finishedAtUnixMs = this.registry.now();
          this.releaseSessionReservation(session);
        }
        await this.cleanupSession(session);
        throw error;
      }
    }

    session.lastStep = step;

    // The generator is suspended at yield, so its own abort signal cannot release the reservation.
    if (
      step.type === "waiting" ||
      step.type === "authorization-code" ||
      step.type === "install-required" ||
      step.type === "installing"
    ) {
      session.inputTimeout = setTimeout(() => {
        void this.cancel(session.sessionId).catch(() => {
          this.registry.log.warn("Failed to cancel an expired authorization session.");
        });
      }, AUTHORIZATION_INPUT_TIMEOUT_MS);
      session.inputTimeout.unref();
    }

    if (step.type === "failed") {
      session.status = "failed";
      session.finishedAtUnixMs = this.registry.now();
      this.releaseSessionReservation(session);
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

    const token = session.reservationToken;
    delete session.reservationToken;
    const claimedTeardown =
      token !== undefined &&
      this.registry.instanceReservations.beginRelease(session.instanceId, token);

    try {
      await this.cleanupSession(session);
      if (session.activeStepPromise !== undefined) {
        await session.activeStepPromise.catch(() => undefined);
      }
      if (claimedTeardown && session.writtenSlots.length > 0) {
        const lockOptions =
          this.registry.keyringStoreOverride !== undefined
            ? { store: this.registry.keyringStoreOverride }
            : {};
        await rollbackWrittenCredentialSlots(
          this.registry.spiritDataDir,
          session.instanceId,
          session.writtenSlots,
          lockOptions,
        );
        session.writtenSlots.length = 0;
      }
    } finally {
      if (claimedTeardown && token !== undefined) {
        this.registry.instanceReservations.finishRelease(session.instanceId, token);
      }
    }
  }

  private armSessionReservationExpiry(session: ActiveAuthorizationSession): void {
    if (session.reservationToken === undefined || session.finishedAtUnixMs === undefined) {
      return;
    }
    const writtenSnapshot = [...session.writtenSlots];
    const lockOptions =
      this.registry.keyringStoreOverride !== undefined
        ? { store: this.registry.keyringStoreOverride }
        : {};
    const onExpireCleanup =
      writtenSnapshot.length > 0
        ? async () => {
            await rollbackWrittenCredentialSlots(
              this.registry.spiritDataDir,
              session.instanceId,
              writtenSnapshot,
              lockOptions,
            );
          }
        : undefined;
    this.registry.instanceReservations.markAuthCompleted(
      session.instanceId,
      session.reservationToken,
      session.finishedAtUnixMs + this.terminalSessionTtlMs,
      onExpireCleanup,
    );
  }

  private releaseSessionReservation(session: ActiveAuthorizationSession): boolean {
    if (session.reservationToken === undefined) {
      return false;
    }
    const token = session.reservationToken;
    delete session.reservationToken;
    return this.registry.instanceReservations.release(session.instanceId, token);
  }

  private evictExpiredSessions(): void {
    const now = this.registry.now();
    for (const [id, session] of this.sessions) {
      if (
        session.finishedAtUnixMs !== undefined &&
        now - session.finishedAtUnixMs >= this.terminalSessionTtlMs
      ) {
        this.sessions.delete(id);
        delete session.reservationToken;
      }
    }
    this.registry.instanceReservations.evictExpired();
  }

  private async cleanupSession(session: ActiveAuthorizationSession): Promise<void> {
    clearTimeout(session.inputTimeout);
    delete session.inputTimeout;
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
