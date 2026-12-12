import { createHash } from "node:crypto";

import type { KeyringStore } from "@spiritagent/config/credentials";
import type {
  ExtensionSpiritConfigCore,
  ProviderInstanceConfigEntry,
  ProviderModelIntentEntry,
} from "@spiritagent/config/provider-config";
import {
  resolveProviderCredentialSlot,
  updateProviderCredentialSlotLocked,
} from "@spiritagent/config/provider-credentials";
import type {
  HostExtensionManager,
  HostExtensionProviderContribution,
  HostInstalledExtension,
} from "@spiritagent/extensions";
import {
  isProviderContractError,
  ModelKnobValidationError,
  ProviderContractError,
  resolveEffectiveKnobs,
  validateProviderConfigAgainstSchema,
  type EffectiveModelKnobs,
  type JsonObject,
  type KnobValidationField,
  type ModelKnobSelection,
  type ModelProfileSource,
  type ProviderAssetsAccessor,
  type ProviderCredentialsAccessor,
  type ProviderError,
  type ProviderImageGenerationRequest,
  type ProviderImageGenerationResult,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
  type ProviderInstancesAccessor,
  type ProviderInstanceSummary,
  type ProviderJsonSchemaRequest,
  type ProviderJsonSchemaResult,
  type ProviderLogger,
  type ProviderManifestCapability,
  type ProviderMessage,
  type ProviderStreamEvent,
  type ProviderToolDefinition,
  type ProviderTurnPurpose,
  type ProviderVideoGenerationRequest,
  type ProviderVideoGenerationResult,
  type ResolvedModelProfile,
} from "@spiritagent/provider";

import {
  buildProviderContributionSummary,
  listProviderContributions,
  parseCatalogTtlMs,
  type ProviderContributionSummary,
} from "./catalog.js";
import {
  resolveProviderContribution,
  resolveProviderContributionFromExtension,
  tryResolveProviderContribution,
} from "./contribution.js";
import {
  ProviderCapabilityUnsupportedError,
  ProviderInstanceUnavailableError,
  ProviderModelNotFoundError,
  type ProviderInstanceUnavailableReason,
} from "./errors.js";
import { ProviderInstanceIdReservations } from "./instance-reservations.js";
import {
  computeCredentialFingerprint,
  ProviderModelArchive,
  resolveModelProfile,
  type ProviderModelArchiveRecord,
} from "./profile-archive.js";

const NOOP_LOGGER: ProviderLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

const DEFAULT_ASSETS_ACCESSOR: ProviderAssetsAccessor = {
  async read() {
    throw new Error("Provider host was configured without an assets accessor.");
  },
  async save() {
    throw new Error("Provider host was configured without an assets accessor.");
  },
};

/**
 * Minimal host API surface forwarded to `HostExtensionManager.activateProvider`.
 * Mirrors the bindable host contract consumed by `@spiritagent/extensions` so host proxies
 * (such as the daemon's unbound host adapter) pass cleanly without `unknown`.
 */
export interface ProviderExtensionHost {
  readonly boundExtensionId?: string;
  forExtension?(extensionId: string): ProviderExtensionHost;
}

export interface ProviderHostRegistryOptions {
  spiritDataDir: string;
  extensionManager: HostExtensionManager;
  fetch?: typeof globalThis.fetch;
  assets?: ProviderAssetsAccessor;
  log?: ProviderLogger;
  now?: () => number;
  extensionHost?: ProviderExtensionHost;
  keyringStore?: KeyringStore;
  env?: NodeJS.ProcessEnv;
}

export interface InspectedProviderModel {
  name: string;
  selection: ProviderModelIntentEntry;
  profile: ResolvedModelProfile | undefined;
  profileSource: ModelProfileSource;
  delisted: boolean;
  knobsError?: string;
  knobsErrorField?: KnobValidationField;
}

export interface InspectedProviderInstance {
  id: string;
  extensionId: string;
  provider: string;
  label?: string;
  enabled: boolean;
  status: "ready" | "unavailable";
  unavailableReason?: ProviderInstanceUnavailableReason;
  unavailableDetail?: string;
  contribution?: ProviderContributionSummary;
  credentialsConfigured: boolean;
  configErrors: string[];
  models: InspectedProviderModel[];
}

export interface LiveProviderInstanceHandle {
  readonly instanceId: string;
  readonly entry: ProviderInstanceConfigEntry;
  readonly contribution: HostExtensionProviderContribution;
  readonly extension: HostInstalledExtension;
  readonly implementation: ProviderImplementation;
  readonly instance: ProviderInstance;
  readonly configHash: string;
  readonly installedAtUnixMs: number;
  readonly signal: AbortSignal;
}

export interface RegistryStreamChatTurnRequest {
  instanceId: string;
  modelName: string;
  purpose: ProviderTurnPurpose;
  system: string[];
  messages: ProviderMessage[];
  tools: ProviderToolDefinition[];
  maxOutputTokens?: number;
  promptCacheKey?: string;
  lastInputTokens?: number;
  knobsOverride?: ModelKnobSelection;
  signal?: AbortSignal;
}

export interface RegistryGenerateJsonSchemaRequest {
  instanceId: string;
  modelName: string;
  purpose: ProviderTurnPurpose;
  system?: string[];
  messages: ProviderMessage[];
  schemaName: string;
  schema: JsonObject;
  maxOutputTokens?: number;
  lastInputTokens?: number;
  knobsOverride?: ModelKnobSelection;
  allowUnlistedModel?: boolean;
  signal?: AbortSignal;
}

export interface RegistryGenerateImageRequest extends Omit<
  ProviderImageGenerationRequest,
  "signal"
> {
  instanceId: string;
  signal?: AbortSignal;
}

export interface RegistryGenerateVideoRequest extends Omit<
  ProviderVideoGenerationRequest,
  "signal"
> {
  instanceId: string;
  signal?: AbortSignal;
}

export interface RefreshCatalogOptions {
  force?: boolean;
  signal?: AbortSignal;
  throwOnError?: boolean;
}

export type ExtensionProviderInstanceSummary = ProviderInstanceSummary;

/** Scoped provider instance accessor passed to an extension's hosted MCP server factories. */
export interface ExtensionProviderInstancesAccessor extends ProviderInstancesAccessor {
  updateCredential(
    instanceId: string,
    slot: string,
    updater: (current: string | undefined) => string | undefined | Promise<string | undefined>,
  ): Promise<string | undefined>;
}

interface CachedInstanceEntry {
  handle: LiveProviderInstanceHandle;
  controller: AbortController;
  unlinkLifecycle: () => void;
  activeOperations: number;
  retired: boolean;
  finalizePromise?: Promise<void>;
}

interface RecordedActivationFailure {
  configHash: string;
  installedAtUnixMs: number;
  reason: ProviderInstanceUnavailableReason;
  detail?: string;
}

function canonicalJson(value: unknown): string {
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

function computeInstanceConfigHash(entry: ProviderInstanceConfigEntry): string {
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

function findMissingDeclaredCapabilities(
  contribution: HostExtensionProviderContribution,
  instance: ProviderInstance,
): ProviderManifestCapability[] {
  const missing: ProviderManifestCapability[] = [];
  for (const capability of contribution.capabilities) {
    switch (capability) {
      case "chat":
        if (typeof instance.chat?.streamTurn !== "function") missing.push(capability);
        break;
      case "jsonSchema":
        if (typeof instance.jsonSchema?.generate !== "function") missing.push(capability);
        break;
      case "imageGeneration":
        if (typeof instance.imageGeneration?.generate !== "function") missing.push(capability);
        break;
      case "videoGeneration":
        if (typeof instance.videoGeneration?.generate !== "function") missing.push(capability);
        break;
      case "catalog":
        if (typeof instance.catalog?.list !== "function") missing.push(capability);
        break;
    }
  }
  return missing;
}

function combineSignals(primary: AbortSignal, secondary?: AbortSignal): AbortSignal {
  if (!secondary) {
    return primary;
  }
  return AbortSignal.any([primary, secondary]);
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true;
  }
  return (
    error instanceof Error &&
    (error.name === "AbortError" || (error as NodeJS.ErrnoException).code === "ABORT_ERR")
  );
}

function toBoundaryProviderError(error: unknown, signal?: AbortSignal): ProviderError {
  if (isProviderContractError(error)) {
    return error.providerError;
  }
  if (isAbortError(error, signal)) {
    return {
      kind: "aborted",
      retryable: false,
      message: error instanceof Error ? error.message : "Request was aborted.",
    };
  }
  return {
    kind: "unknown",
    retryable: false,
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Strips `providerState` from assistant messages produced by a different provider instance so
 * extensions only ever receive opaque state belonging to the active instance.
 */
function isolateHistoryProviderState(
  messages: readonly ProviderMessage[],
  instanceId: string,
): ProviderMessage[] {
  return messages.map((message) => {
    if (message.role !== "assistant" || !message.providerState) {
      return message;
    }
    if (message.providerState.producer.instanceId === instanceId) {
      return message;
    }
    const { providerState: _dropped, ...neutral } = message;
    return neutral;
  });
}

/**
 * Shared provider extension registry used by both Daemon (`packages/server`) and ACP
 * (`packages/acp-server`). Owns static listing, lazy activation, instance caching, capability
 * boundary protection, catalog archive refresh, and MCP `requiresProviderInstance` gating.
 */
export class ProviderHostRegistry {
  readonly spiritDataDir: string;
  readonly extensionManager: HostExtensionManager;
  readonly archive: ProviderModelArchive;
  readonly fetch: typeof globalThis.fetch;
  readonly assets: ProviderAssetsAccessor;
  readonly log: ProviderLogger;
  readonly now: () => number;
  readonly extensionHost: ProviderExtensionHost;
  readonly keyringStoreOverride: KeyringStore | undefined;
  readonly envOverride: NodeJS.ProcessEnv | undefined;
  readonly instanceReservations: ProviderInstanceIdReservations;

  private readonly liveInstances = new Map<string, CachedInstanceEntry>();
  private readonly retiredInstances = new Set<CachedInstanceEntry>();
  private readonly entryByInstance = new WeakMap<ProviderInstance, CachedInstanceEntry>();
  private readonly pendingActivations = new Map<string, Promise<LiveProviderInstanceHandle>>();
  private readonly pendingCatalogRefreshes = new Map<
    string,
    Promise<ProviderModelArchiveRecord | undefined>
  >();
  private readonly pendingCredentialUpdates = new Map<string, Promise<void>>();
  private readonly pendingArchiveWrites = new Map<string, Promise<void>>();
  private readonly activationFailures = new Map<string, RecordedActivationFailure>();

  constructor(options: ProviderHostRegistryOptions) {
    this.spiritDataDir = options.spiritDataDir;
    this.extensionManager = options.extensionManager;
    this.archive = new ProviderModelArchive(options.spiritDataDir);
    this.fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.assets = options.assets ?? DEFAULT_ASSETS_ACCESSOR;
    this.log = options.log ?? NOOP_LOGGER;
    this.now = options.now ?? (() => Date.now());
    this.extensionHost = options.extensionHost ?? {};
    this.keyringStoreOverride = options.keyringStore;
    this.envOverride = options.env;
    this.instanceReservations = new ProviderInstanceIdReservations(this.now);
  }

  /** Lists all provider contributions from installed enabled extensions with zero JS activation. */
  async listContributions(locale?: string): Promise<ProviderContributionSummary[]> {
    return listProviderContributions(this.extensionManager, locale ? { locale } : undefined);
  }

  /**
   * Statically inspects every configured instance in `config.providers` with zero extension JS
   * activation. Unavailable extensions/contributions are tolerated and reported with reasons.
   */
  async inspectInstances(
    config: ExtensionSpiritConfigCore,
    locale?: string,
  ): Promise<InspectedProviderInstance[]> {
    const [installedList, defaultLocaleList] = await Promise.all([
      this.extensionManager.list(locale ? { locale } : undefined),
      this.extensionManager.list({ locale: "en" }),
    ]);

    const installedById = new Map<string, HostInstalledExtension>(
      installedList.map((ext) => [ext.id, ext]),
    );
    const defaultDisplayNames = new Map<string, string>();
    for (const ext of defaultLocaleList) {
      for (const provider of ext.manifest.contributes?.providers ?? []) {
        defaultDisplayNames.set(`${ext.id}\0${provider.id}`, provider.displayName);
      }
    }

    const results: InspectedProviderInstance[] = [];
    for (const entry of config.providers) {
      const enabled = entry.enabled !== false;
      const resolution = resolveProviderContributionFromExtension(
        installedById.get(entry.extensionId),
        entry.extensionId,
        entry.provider,
      );
      const ext = resolution.extension;
      const contribution = resolution.contribution;

      let contributionSummary: ProviderContributionSummary | undefined;
      if (ext && contribution) {
        const defaultDisplayName =
          defaultDisplayNames.get(`${ext.id}\0${contribution.id}`) ?? contribution.displayName;
        contributionSummary = await buildProviderContributionSummary(
          ext,
          contribution,
          defaultDisplayName,
        );
      }

      const configErrors = contribution?.configSchema
        ? validateProviderConfigAgainstSchema(contribution.configSchema, entry.config)
        : [];

      let status: "ready" | "unavailable" = "ready";
      let unavailableReason: ProviderInstanceUnavailableReason | undefined;
      let unavailableDetail: string | undefined;

      if (!enabled) {
        status = "unavailable";
        unavailableReason = "instance-disabled";
      } else if (!resolution.ok) {
        status = "unavailable";
        unavailableReason = resolution.reason;
        unavailableDetail = resolution.detail;
      } else {
        const failure = this.activationFailures.get(entry.id);
        const configHash = computeInstanceConfigHash(entry);
        if (
          failure &&
          failure.configHash === configHash &&
          failure.installedAtUnixMs === resolution.extension.installedAtUnixMs
        ) {
          status = "unavailable";
          unavailableReason = failure.reason;
          unavailableDetail = failure.detail;
        }
      }

      const fingerprint = contribution
        ? this.computeInstanceCredentialFingerprint(entry, contribution)
        : undefined;
      const archiveRecord = await this.archive.read(entry.id, fingerprint);
      let cachedInstance = this.liveInstances.get(entry.id)?.handle.instance;
      if (!cachedInstance && enabled && status === "ready") {
        for (const retired of this.retiredInstances) {
          if (
            !retired.finalizePromise &&
            retired.handle.instanceId === entry.id &&
            retired.handle.entry.extensionId === entry.extensionId &&
            retired.handle.entry.provider === entry.provider
          ) {
            cachedInstance = retired.handle.instance;
            break;
          }
        }
      }
      const describeModel = cachedInstance?.describeModel?.bind(cachedInstance);

      const models: InspectedProviderModel[] = entry.models.map((modelEntry) => {
        const resolved = resolveModelProfile({
          modelEntry,
          ...(archiveRecord !== undefined ? { archiveRecord } : {}),
          ...(describeModel !== undefined ? { describeModel } : {}),
        });
        let knobsError: string | undefined;
        let knobsErrorField: KnobValidationField | undefined;
        try {
          resolveEffectiveKnobs({
            profile: resolved.profile,
            selection: modelEntry,
          });
        } catch (error) {
          if (error instanceof ModelKnobValidationError) {
            knobsError = error.message;
            knobsErrorField = error.field;
          }
        }
        return {
          name: modelEntry.name,
          selection: modelEntry,
          profile: resolved.profile,
          profileSource: resolved.profileSource,
          delisted: resolved.delisted,
          ...(knobsError !== undefined ? { knobsError } : {}),
          ...(knobsErrorField !== undefined ? { knobsErrorField } : {}),
        };
      });

      const credentialsConfigured = contribution
        ? contribution.credentialSlots
            .filter((slot) => slot.required !== false)
            .every(
              (slot) =>
                resolveProviderCredentialSlot(entry.id, slot.key, entry.credentials?.[slot.key], {
                  ...(this.envOverride !== undefined ? { env: this.envOverride } : {}),
                  ...(this.keyringStoreOverride !== undefined
                    ? { store: this.keyringStoreOverride }
                    : {}),
                }) !== undefined,
            )
        : false;

      results.push({
        id: entry.id,
        extensionId: entry.extensionId,
        provider: entry.provider,
        ...(entry.label !== undefined ? { label: entry.label } : {}),
        enabled,
        status,
        ...(unavailableReason !== undefined ? { unavailableReason } : {}),
        ...(unavailableDetail !== undefined ? { unavailableDetail } : {}),
        ...(contributionSummary !== undefined ? { contribution: contributionSummary } : {}),
        credentialsConfigured,
        configErrors,
        models,
      });
    }

    return results;
  }

  /** Lazily activates and caches a live `ProviderInstance` for `instanceId`. */
  async getInstance(
    config: ExtensionSpiritConfigCore,
    instanceId: string,
  ): Promise<LiveProviderInstanceHandle> {
    const entry = config.providers.find((candidate) => candidate.id === instanceId);
    if (!entry) {
      throw new ProviderInstanceUnavailableError(
        instanceId,
        "contribution-missing",
        `Provider instance "${instanceId}" is not configured.`,
      );
    }
    if (entry.enabled === false) {
      throw new ProviderInstanceUnavailableError(instanceId, "instance-disabled");
    }

    const { extension: ext, contribution } = await resolveProviderContribution(
      this.extensionManager,
      {
        extensionId: entry.extensionId,
        providerId: entry.provider,
        instanceId,
      },
    );

    const schemaErrors = validateProviderConfigAgainstSchema(
      contribution.configSchema,
      entry.config,
    );
    if (schemaErrors.length > 0) {
      throw new ProviderInstanceUnavailableError(
        instanceId,
        "activation-failed",
        schemaErrors.join(" "),
      );
    }

    const configHash = computeInstanceConfigHash(entry);
    const cached = this.liveInstances.get(instanceId);
    if (
      cached &&
      cached.handle.configHash === configHash &&
      cached.handle.installedAtUnixMs === ext.installedAtUnixMs &&
      !cached.controller.signal.aborted
    ) {
      // Connection config is unchanged, so reuse the live instance while refreshing the latest
      // user-intent entry (models, knobs, label) from the caller's config snapshot.
      cached.handle = { ...cached.handle, entry };
      return cached.handle;
    }

    if (cached) {
      await this.disposeInstance(instanceId, { abortInFlight: false });
    }

    const pendingKey = `${instanceId}\0${configHash}\0${ext.installedAtUnixMs}`;
    const existingPending = this.pendingActivations.get(pendingKey);
    if (existingPending) {
      return existingPending;
    }

    const activationTask = this.activateInstanceInner(entry, ext, contribution, configHash);
    this.pendingActivations.set(pendingKey, activationTask);
    try {
      return await activationTask;
    } finally {
      if (this.pendingActivations.get(pendingKey) === activationTask) {
        this.pendingActivations.delete(pendingKey);
      }
    }
  }

  private async activateInstanceInner(
    entry: ProviderInstanceConfigEntry,
    ext: HostInstalledExtension,
    contribution: HostExtensionProviderContribution,
    configHash: string,
  ): Promise<LiveProviderInstanceHandle> {
    let activated: Awaited<ReturnType<HostExtensionManager["activateProvider"]>>;
    try {
      activated = await this.extensionManager.activateProvider({
        extensionId: entry.extensionId,
        providerId: entry.provider,
        host: this.extensionHost,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.activationFailures.set(entry.id, {
        configHash,
        installedAtUnixMs: ext.installedAtUnixMs,
        reason: "activation-failed",
        detail,
      });
      throw new ProviderInstanceUnavailableError(entry.id, "activation-failed", detail, {
        cause: error,
      });
    }

    const controller = new AbortController();
    let cachedEntry: CachedInstanceEntry | undefined;
    const onLifecycleAbort = () => {
      if (cachedEntry) {
        if (this.liveInstances.get(entry.id) === cachedEntry) {
          this.liveInstances.delete(entry.id);
        }
        void this.finalizeCachedInstance(cachedEntry);
      } else {
        controller.abort(activated.lifecycleSignal.reason);
      }
    };
    if (activated.lifecycleSignal.aborted) {
      controller.abort(activated.lifecycleSignal.reason);
      throw new ProviderInstanceUnavailableError(
        entry.id,
        "activation-failed",
        `Extension "${entry.extensionId}" lifecycle was aborted during activation.`,
      );
    }
    activated.lifecycleSignal.addEventListener("abort", onLifecycleAbort, { once: true });
    const unlinkLifecycle = () => {
      activated.lifecycleSignal.removeEventListener("abort", onLifecycleAbort);
    };

    const credentials = this.createScopedCredentialsAccessor(entry, contribution);
    const ctx: ProviderInstanceContext = {
      instanceId: entry.id,
      config: structuredClone(entry.config),
      credentials,
      fetch: this.fetch,
      assets: this.assets,
      log: this.log,
      signal: controller.signal,
    };

    let instance: ProviderInstance;
    try {
      instance = await activated.implementation.createInstance(ctx);
    } catch (error) {
      unlinkLifecycle();
      controller.abort();
      const detail = error instanceof Error ? error.message : String(error);
      this.activationFailures.set(entry.id, {
        configHash,
        installedAtUnixMs: ext.installedAtUnixMs,
        reason: "activation-failed",
        detail,
      });
      throw new ProviderInstanceUnavailableError(entry.id, "activation-failed", detail, {
        cause: error,
      });
    }

    if (activated.lifecycleSignal.aborted || controller.signal.aborted) {
      unlinkLifecycle();
      controller.abort(activated.lifecycleSignal.reason);
      try {
        await instance.dispose?.();
      } catch {
        // Ignore cleanup errors when extension unloaded during activation.
      }
      throw new ProviderInstanceUnavailableError(
        entry.id,
        "activation-failed",
        `Extension "${entry.extensionId}" lifecycle was aborted during activation.`,
      );
    }

    const missingCapabilities = findMissingDeclaredCapabilities(contribution, instance);
    if (missingCapabilities.length > 0) {
      unlinkLifecycle();
      controller.abort();
      try {
        await instance.dispose?.();
      } catch {
        // Ignore cleanup errors from a mismatched instance.
      }
      const detail = `Manifest declares [${contribution.capabilities.join(", ")}] but runtime instance is missing [${missingCapabilities.join(", ")}].`;
      this.activationFailures.set(entry.id, {
        configHash,
        installedAtUnixMs: ext.installedAtUnixMs,
        reason: "capability-mismatch",
        detail,
      });
      throw new ProviderInstanceUnavailableError(entry.id, "capability-mismatch", detail);
    }

    this.activationFailures.delete(entry.id);
    const handle: LiveProviderInstanceHandle = {
      instanceId: entry.id,
      entry,
      contribution,
      extension: ext,
      implementation: activated.implementation,
      instance,
      configHash,
      installedAtUnixMs: ext.installedAtUnixMs,
      signal: controller.signal,
    };
    cachedEntry = {
      handle,
      controller,
      unlinkLifecycle,
      activeOperations: 0,
      retired: false,
    };
    this.liveInstances.set(entry.id, cachedEntry);
    this.entryByInstance.set(instance, cachedEntry);
    return handle;
  }

  /** Creates a credentials accessor restricted strictly to the contribution's declared slots. */
  createScopedCredentialsAccessor(
    entry: Pick<ProviderInstanceConfigEntry, "id" | "credentials">,
    contribution: Pick<HostExtensionProviderContribution, "id" | "credentialSlots">,
  ): ProviderCredentialsAccessor {
    const allowedSlots = new Set(contribution.credentialSlots.map((slot) => slot.key));
    const assertSlot = (slot: string): void => {
      if (!allowedSlots.has(slot)) {
        throw new Error(
          `Credential slot "${slot}" is not declared by provider "${contribution.id}".`,
        );
      }
    };
    return {
      get: async (slot) => {
        assertSlot(slot);
        return resolveProviderCredentialSlot(entry.id, slot, entry.credentials?.[slot], {
          ...(this.envOverride !== undefined ? { env: this.envOverride } : {}),
          ...(this.keyringStoreOverride !== undefined ? { store: this.keyringStoreOverride } : {}),
        });
      },
      update: async (slot, updater) => {
        assertSlot(slot);
        const lockKey = `${entry.id}\0${slot}`;
        const previous = this.pendingCredentialUpdates.get(lockKey) ?? Promise.resolve();
        let release!: () => void;
        const currentTask = new Promise<void>((resolve) => {
          release = resolve;
        });
        const chained = previous.then(() => currentTask);
        this.pendingCredentialUpdates.set(lockKey, chained);
        await previous;
        try {
          let hadSlotBefore = false;
          let previousFingerprint: string | undefined;
          const updated = await updateProviderCredentialSlotLocked(
            this.spiritDataDir,
            entry.id,
            slot,
            async (current) => {
              hadSlotBefore = current !== undefined && current.trim().length > 0;
              previousFingerprint = this.computeInstanceCredentialFingerprint(entry, contribution);
              return updater(current);
            },
            this.keyringStoreOverride !== undefined ? { store: this.keyringStoreOverride } : {},
          );
          if (
            hadSlotBefore &&
            updated !== undefined &&
            updated.trim().length > 0 &&
            previousFingerprint !== undefined
          ) {
            await this.withArchiveWriteLock(entry.id, async () => {
              const nextFingerprint = this.computeInstanceCredentialFingerprint(
                entry,
                contribution,
              );
              if (nextFingerprint !== previousFingerprint) {
                const existing = await this.archive.read(entry.id, previousFingerprint);
                if (existing) {
                  await this.archive.write({
                    instanceId: existing.instanceId,
                    extensionId: existing.extensionId,
                    provider: existing.provider,
                    fetchedAtUnixMs: existing.fetchedAtUnixMs,
                    credentialFingerprint: nextFingerprint,
                    ttlMs: existing.ttlMs,
                    models: existing.models,
                  });
                }
              }
            });
          }
          return updated;
        } finally {
          release();
          if (this.pendingCredentialUpdates.get(lockKey) === chained) {
            this.pendingCredentialUpdates.delete(lockKey);
          }
        }
      },
    };
  }

  private async withArchiveWriteLock<T>(instanceId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.pendingArchiveWrites.get(instanceId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.pendingArchiveWrites.set(instanceId, chained);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.pendingArchiveWrites.get(instanceId) === chained) {
        this.pendingArchiveWrites.delete(instanceId);
      }
    }
  }

  /** Computes the credential fingerprint for an instance across its declared slots (0 activation). */
  computeInstanceCredentialFingerprint(
    entry: Pick<ProviderInstanceConfigEntry, "id" | "credentials">,
    contribution: Pick<HostExtensionProviderContribution, "credentialSlots">,
  ): string {
    const values: Record<string, string | undefined> = {};
    for (const slot of contribution.credentialSlots) {
      values[slot.key] = resolveProviderCredentialSlot(
        entry.id,
        slot.key,
        entry.credentials?.[slot.key],
        {
          ...(this.envOverride !== undefined ? { env: this.envOverride } : {}),
          ...(this.keyringStoreOverride !== undefined ? { store: this.keyringStoreOverride } : {}),
        },
      );
    }
    return computeCredentialFingerprint(values);
  }

  private async resolveModelAndKnobs(
    handle: LiveProviderInstanceHandle,
    modelName: string,
    options: {
      lastInputTokens?: number;
      knobsOverride?: ModelKnobSelection;
      allowUnlistedModel?: boolean;
    } = {},
  ): Promise<{
    profile: ResolvedModelProfile | undefined;
    knobs: EffectiveModelKnobs;
  }> {
    const modelEntry = handle.entry.models.find((model) => model.name === modelName);
    if (!modelEntry && !options.allowUnlistedModel) {
      throw new ProviderModelNotFoundError(handle.instanceId, modelName);
    }

    const fingerprint = this.computeInstanceCredentialFingerprint(
      handle.entry,
      handle.contribution,
    );
    const archiveRecord = await this.archive.read(handle.instanceId, fingerprint);
    const describeModel = handle.instance.describeModel?.bind(handle.instance);
    const resolved = resolveModelProfile({
      modelEntry: modelEntry ?? { name: modelName },
      ...(archiveRecord !== undefined ? { archiveRecord } : {}),
      ...(describeModel !== undefined ? { describeModel } : {}),
    });

    const knobs = resolveEffectiveKnobs({
      profile: resolved.profile,
      selection: options.knobsOverride ?? modelEntry,
      ...(options.lastInputTokens !== undefined
        ? { lastInputTokens: options.lastInputTokens }
        : {}),
    });

    return { profile: resolved.profile, knobs };
  }

  /** Boundary-protected streaming chat turn with fail-fast knob validation and state isolation. */
  async *streamChatTurn(
    config: ExtensionSpiritConfigCore,
    request: RegistryStreamChatTurnRequest,
  ): AsyncIterable<ProviderStreamEvent> {
    const handle = await this.getInstance(config, request.instanceId);
    if (!handle.instance.chat) {
      throw new ProviderCapabilityUnsupportedError(request.instanceId, "chat");
    }
    const releaseOperation = this.acquireOperation(handle.instance);
    try {
      const { profile, knobs } = await this.resolveModelAndKnobs(handle, request.modelName, {
        ...(request.lastInputTokens !== undefined
          ? { lastInputTokens: request.lastInputTokens }
          : {}),
        ...(request.knobsOverride !== undefined ? { knobsOverride: request.knobsOverride } : {}),
      });

      const signal = combineSignals(handle.signal, request.signal);
      const messages = isolateHistoryProviderState(request.messages, request.instanceId);

      try {
        const iterable = handle.instance.chat.streamTurn({
          purpose: request.purpose,
          model: { name: request.modelName, profile },
          knobs,
          system: request.system,
          messages,
          tools: request.tools,
          ...(request.maxOutputTokens !== undefined
            ? { maxOutputTokens: request.maxOutputTokens }
            : {}),
          ...(request.promptCacheKey !== undefined
            ? { promptCacheKey: request.promptCacheKey }
            : {}),
          signal,
        });

        for await (const event of iterable) {
          yield event;
        }
      } catch (error) {
        yield { type: "error", error: toBoundaryProviderError(error, signal) };
      }
    } finally {
      releaseOperation();
    }
  }

  /** Boundary-protected structured JSON-Schema generation. */
  async generateJsonSchema(
    config: ExtensionSpiritConfigCore,
    request: RegistryGenerateJsonSchemaRequest,
  ): Promise<ProviderJsonSchemaResult> {
    const handle = await this.getInstance(config, request.instanceId);
    if (!handle.instance.jsonSchema) {
      throw new ProviderCapabilityUnsupportedError(request.instanceId, "jsonSchema");
    }
    const releaseOperation = this.acquireOperation(handle.instance);
    try {
      const { profile, knobs } = await this.resolveModelAndKnobs(handle, request.modelName, {
        ...(request.lastInputTokens !== undefined
          ? { lastInputTokens: request.lastInputTokens }
          : {}),
        ...(request.knobsOverride !== undefined ? { knobsOverride: request.knobsOverride } : {}),
        ...(request.allowUnlistedModel !== undefined
          ? { allowUnlistedModel: request.allowUnlistedModel }
          : {}),
      });

      const signal = combineSignals(handle.signal, request.signal);
      if (signal.aborted) {
        throw new ProviderContractError({
          kind: "aborted",
          message: "JSON schema generation aborted.",
          retryable: false,
        });
      }
      const payload: ProviderJsonSchemaRequest = {
        purpose: request.purpose,
        model: { name: request.modelName, profile },
        knobs,
        ...(request.system !== undefined ? { system: request.system } : {}),
        messages: isolateHistoryProviderState(request.messages, request.instanceId),
        schemaName: request.schemaName,
        schema: request.schema,
        ...(request.maxOutputTokens !== undefined
          ? { maxOutputTokens: request.maxOutputTokens }
          : {}),
        signal,
      };

      try {
        return await handle.instance.jsonSchema.generate(payload);
      } catch (error) {
        if (isProviderContractError(error)) {
          throw error;
        }
        throw new ProviderContractError(toBoundaryProviderError(error, signal), { cause: error });
      }
    } finally {
      releaseOperation();
    }
  }

  /** Boundary-protected image generation. */
  async generateImage(
    config: ExtensionSpiritConfigCore,
    request: RegistryGenerateImageRequest,
  ): Promise<ProviderImageGenerationResult> {
    const handle = await this.getInstance(config, request.instanceId);
    if (!handle.instance.imageGeneration) {
      throw new ProviderCapabilityUnsupportedError(request.instanceId, "imageGeneration");
    }
    const releaseOperation = this.acquireOperation(handle.instance);
    try {
      const signal = combineSignals(handle.signal, request.signal);
      const { instanceId: _id, signal: _sig, ...rest } = request;
      try {
        return await handle.instance.imageGeneration.generate({ ...rest, signal });
      } catch (error) {
        if (isProviderContractError(error)) {
          throw error;
        }
        throw new ProviderContractError(toBoundaryProviderError(error, signal), { cause: error });
      }
    } finally {
      releaseOperation();
    }
  }

  /** Boundary-protected video generation. */
  async generateVideo(
    config: ExtensionSpiritConfigCore,
    request: RegistryGenerateVideoRequest,
  ): Promise<ProviderVideoGenerationResult> {
    const handle = await this.getInstance(config, request.instanceId);
    if (!handle.instance.videoGeneration) {
      throw new ProviderCapabilityUnsupportedError(request.instanceId, "videoGeneration");
    }
    const releaseOperation = this.acquireOperation(handle.instance);
    try {
      const signal = combineSignals(handle.signal, request.signal);
      const { instanceId: _id, signal: _sig, ...rest } = request;
      try {
        return await handle.instance.videoGeneration.generate({ ...rest, signal });
      } catch (error) {
        if (isProviderContractError(error)) {
          throw error;
        }
        throw new ProviderContractError(toBoundaryProviderError(error, signal), { cause: error });
      }
    } finally {
      releaseOperation();
    }
  }

  /**
   * Refreshes an instance's persisted model profile archive with per-instance concurrent
   * deduplication. NEVER writes back to `config.json`. Falls back to a stale archive on
   * network/offline errors unless `throwOnError` is true.
   */
  async refreshCatalog(
    config: ExtensionSpiritConfigCore,
    instanceId: string,
    options: RefreshCatalogOptions = {},
  ): Promise<ProviderModelArchiveRecord | undefined> {
    const entry = config.providers.find((candidate) => candidate.id === instanceId);
    if (!entry || entry.enabled === false) {
      return undefined;
    }

    const resolution = await tryResolveProviderContribution(this.extensionManager, {
      extensionId: entry.extensionId,
      providerId: entry.provider,
    });
    if (!resolution.ok || !resolution.contribution.models.catalog) {
      return undefined;
    }
    const { contribution } = resolution;

    const fingerprint = this.computeInstanceCredentialFingerprint(entry, contribution);
    const existing = await this.archive.read(instanceId, fingerprint);
    if (!options.force && existing && this.archive.isFresh(existing, this.now())) {
      return existing;
    }

    let task = this.pendingCatalogRefreshes.get(instanceId);
    if (!task) {
      const created = (async (): Promise<ProviderModelArchiveRecord | undefined> => {
        const handle = await this.getInstance(config, instanceId);
        if (!handle.instance.catalog) {
          return undefined;
        }
        const signal = combineSignals(handle.signal, options.signal);
        const models = await handle.instance.catalog.list(signal);
        return await this.withArchiveWriteLock(entry.id, async () => {
          const latestFingerprint = this.computeInstanceCredentialFingerprint(entry, contribution);
          return await this.archive.write({
            instanceId: entry.id,
            extensionId: entry.extensionId,
            provider: entry.provider,
            fetchedAtUnixMs: this.now(),
            credentialFingerprint: latestFingerprint,
            ttlMs: parseCatalogTtlMs(contribution.catalogTtl),
            models,
          });
        });
      })();
      this.pendingCatalogRefreshes.set(instanceId, created);
      const clearPending = () => {
        if (this.pendingCatalogRefreshes.get(instanceId) === created) {
          this.pendingCatalogRefreshes.delete(instanceId);
        }
      };
      created.then(clearPending, clearPending);
      task = created;
    }

    try {
      const refreshed = await task;
      return refreshed ?? existing;
    } catch (error) {
      this.log.warn("Provider catalog refresh failed; keeping stale archive if available.", {
        instanceId,
        message: error instanceof Error ? error.message : String(error),
      });
      if (options.throwOnError) {
        throw error;
      }
      return existing;
    }
  }

  /**
   * Background startup refresh for configured instances ONLY. Never activates extensions that have
   * no enabled instance in `config.providers`.
   */
  async refreshAllConfiguredCatalogs(
    config: ExtensionSpiritConfigCore,
    options: RefreshCatalogOptions = {},
  ): Promise<Map<string, ProviderModelArchiveRecord | undefined>> {
    const results = new Map<string, ProviderModelArchiveRecord | undefined>();
    const tasks = config.providers
      .filter((entry) => entry.enabled !== false)
      .map(async (entry) => {
        const record = await this.refreshCatalog(config, entry.id, options);
        results.set(entry.id, record);
      });
    await Promise.all(tasks);
    return results;
  }

  /** Tests connectivity for an instance by invoking `testConnection` (or `catalog.list` fallback). */
  async testInstanceConnection(
    config: ExtensionSpiritConfigCore,
    instanceId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const handle = await this.getInstance(config, instanceId);
    const combined = combineSignals(handle.signal, signal);
    if (handle.instance.testConnection) {
      await handle.instance.testConnection(combined);
      return;
    }
    if (handle.instance.catalog) {
      await handle.instance.catalog.list(combined);
    }
  }

  /**
   * MCP `requiresProviderInstance` gate predicate (zero extension activation): returns true iff
   * at least one enabled instance of `(extensionId, providerId)` has all required credential slots
   * resolvable.
   */
  async isProviderInstanceConfigured(
    config: ExtensionSpiritConfigCore,
    extensionId: string,
    providerId: string,
  ): Promise<boolean> {
    const resolution = await tryResolveProviderContribution(this.extensionManager, {
      extensionId,
      providerId,
    });
    if (!resolution.ok) {
      return false;
    }
    const { contribution } = resolution;

    const requiredSlots = contribution.credentialSlots.filter((slot) => slot.required !== false);
    for (const entry of config.providers) {
      if (
        entry.enabled === false ||
        entry.extensionId !== extensionId ||
        entry.provider !== providerId
      ) {
        continue;
      }
      const allPresent = requiredSlots.every(
        (slot) =>
          resolveProviderCredentialSlot(entry.id, slot.key, entry.credentials?.[slot.key], {
            ...(this.envOverride !== undefined ? { env: this.envOverride } : {}),
            ...(this.keyringStoreOverride !== undefined
              ? { store: this.keyringStoreOverride }
              : {}),
          }) !== undefined,
      );
      if (allPresent) {
        return true;
      }
    }
    return false;
  }

  /**
   * Creates an isolated provider-instance accessor for extension-hosted MCP servers belonging to
   * `extensionId`. The accessor can only inspect enabled instances owned by `extensionId`.
   */
  createExtensionProviderAccessor(
    extensionId: string,
    getConfig: () => ExtensionSpiritConfigCore | Promise<ExtensionSpiritConfigCore>,
  ): ExtensionProviderInstancesAccessor {
    const loadOwnedInstance = async (
      instanceId: string,
    ): Promise<{
      entry: ProviderInstanceConfigEntry;
      contribution: HostExtensionProviderContribution;
    }> => {
      const [config, ext] = await Promise.all([
        getConfig(),
        this.extensionManager.get(extensionId),
      ]);
      if (!ext || !ext.enabled) {
        throw new Error(`Extension "${extensionId}" is not available.`);
      }
      const entry = config.providers.find(
        (candidate) =>
          candidate.id === instanceId &&
          candidate.extensionId === extensionId &&
          candidate.enabled !== false,
      );
      if (!entry) {
        throw new Error(
          `Provider instance "${instanceId}" is not available to extension "${extensionId}".`,
        );
      }
      const resolution = resolveProviderContributionFromExtension(ext, extensionId, entry.provider);
      if (!resolution.ok) {
        throw new Error(
          `Contribution "${entry.provider}" is missing on extension "${extensionId}".`,
        );
      }
      return { entry, contribution: resolution.contribution };
    };

    return {
      listInstances: async (providerId) => {
        const config = await getConfig();
        return config.providers
          .filter(
            (entry) =>
              entry.extensionId === extensionId &&
              entry.enabled !== false &&
              (providerId === undefined || entry.provider === providerId),
          )
          .map((entry) => ({
            instanceId: entry.id,
            provider: entry.provider,
            ...(entry.label !== undefined ? { label: entry.label } : {}),
            config: structuredClone(entry.config),
          }));
      },
      getInstanceConfig: async (instanceId) => {
        try {
          const { entry } = await loadOwnedInstance(instanceId);
          return structuredClone(entry.config);
        } catch {
          return undefined;
        }
      },
      getCredential: async (instanceId, slot) => {
        const { entry, contribution } = await loadOwnedInstance(instanceId);
        return this.createScopedCredentialsAccessor(entry, contribution).get(slot);
      },
      updateCredential: async (instanceId, slot, updater) => {
        const { entry, contribution } = await loadOwnedInstance(instanceId);
        return this.createScopedCredentialsAccessor(entry, contribution).update(slot, updater);
      },
    };
  }

  private acquireOperation(instance: ProviderInstance): () => void {
    const cached = this.entryByInstance.get(instance);
    if (!cached) {
      return () => {};
    }
    cached.activeOperations += 1;
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      cached.activeOperations = Math.max(0, cached.activeOperations - 1);
      if (cached.retired && cached.activeOperations === 0) {
        void this.finalizeCachedInstance(cached);
      }
    };
  }

  private finalizeCachedInstance(cached: CachedInstanceEntry): Promise<void> {
    if (cached.finalizePromise) {
      return cached.finalizePromise;
    }
    const task = (async () => {
      cached.unlinkLifecycle();
      cached.controller.abort();
      try {
        await cached.handle.instance.dispose?.();
      } catch {
        // Ignore individual dispose failures during teardown.
      } finally {
        this.retiredInstances.delete(cached);
      }
    })();
    cached.finalizePromise = task;
    return task;
  }

  /**
   * Disposes and removes one cached live instance.
   * When `abortInFlight` is false and operations are still running on the cached instance,
   * the instance is retired from the cache and disposed once those in-flight operations complete
   * so reconnecting or updating an instance does not abort an active turn.
   * When `abortInFlight` is not false (disconnect, disable, explicit teardown), any previously
   * retired handles for `instanceId` are also aborted and disposed immediately.
   */
  async disposeInstance(
    instanceId: string,
    options: { abortInFlight?: boolean } = {},
  ): Promise<void> {
    this.activationFailures.delete(instanceId);
    const cached = this.liveInstances.get(instanceId);
    const tasks: Promise<void>[] = [];
    if (cached) {
      this.liveInstances.delete(instanceId);
      if (options.abortInFlight === false && cached.activeOperations > 0) {
        cached.retired = true;
        this.retiredInstances.add(cached);
      } else {
        tasks.push(this.finalizeCachedInstance(cached));
      }
    }
    if (options.abortInFlight !== false) {
      for (const retired of this.retiredInstances) {
        if (retired.handle.instanceId === instanceId) {
          tasks.push(this.finalizeCachedInstance(retired));
        }
      }
    }
    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  }

  /** Disposes all live and retired provider instances cached in this registry. */
  async dispose(): Promise<void> {
    const ids = [...this.liveInstances.keys()];
    const retired = [...this.retiredInstances];
    await Promise.all([
      ...ids.map((id) => this.disposeInstance(id)),
      ...retired.map((entry) => this.finalizeCachedInstance(entry)),
    ]);
    this.activationFailures.clear();
    this.instanceReservations.clear();
  }
}
