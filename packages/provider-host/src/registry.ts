import type { KeyringStore } from "@spiritagent/config/credentials";
import type {
  ExtensionSpiritConfigCore,
  ProviderInstanceConfigEntry,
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
  type HarnessEvent,
  type HarnessTurnRequest,
  isProviderContractError,
  ProviderContractError,
  resolveEffectiveKnobs,
  resolveModelOperations,
  validateProviderConfigAgainstSchema,
  validateModelCapabilityOptions,
  type EffectiveModelKnobs,
  type JsonObject,
  type ModelKnobSelection,
  type ModelProfile,
  type ProviderAssetsAccessor,
  type ProviderConnectionResult,
  type ProviderCredentialsAccessor,
  type ProviderError,
  isCoreModelCapability,
  type ProviderModelCapabilityRequest,
  type ProviderGeneratedMediaItem,
  type ResolvedModelCapability,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
  type ProviderInstancesAccessor,
  type ProviderInstanceSummary,
  type ProviderJsonSchemaRequest,
  type ProviderJsonSchemaResult,
  type ProviderLogger,
  type ProviderMessage,
  type ProviderRequestModel,
  type ProviderStreamEvent,
  type ProviderToolDefinition,
  type ProviderTurnPurpose,
  type ResolvedModelProfile,
} from "@spiritagent/provider";

import {
  decorateProviderBuiltinToolStream,
  harnessToolPresentation,
} from "./builtin-tool-presentation.js";
import {
  buildProviderContributionSummary,
  resolveProviderModelCapability,
  isExplicitEnglishProviderLocale,
  listProviderContributions,
  parseCatalogTtlMs,
  type ProviderContributionSummary,
} from "./catalog.js";
import {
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
  computeInstanceConfigHash,
  deepEqualJson,
  ProviderModelArchive,
  resolveEffectiveProviderModel,
  resolveEffectiveProviderModels,
  type EffectiveProviderModel,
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

export interface ProviderCatalogChangedEvent {
  instanceId: string;
  extensionId: string;
  provider: string;
  fetchedAtUnixMs: number;
  modelCount: number;
}

export interface ProviderCatalogStatus {
  state: "unloaded" | "loading" | "ready" | "empty";
  refreshing: boolean;
  fetchedAtUnixMs?: number;
  stale?: boolean;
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
  onCatalogChanged?: (event: ProviderCatalogChangedEvent) => void;
}

export type InspectedProviderModel = EffectiveProviderModel;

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
  modelCapabilities?: ResolvedModelCapability[];
  credentialsConfigured: boolean;
  configErrors: string[];
  models: InspectedProviderModel[];
  catalog?: ProviderCatalogStatus;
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

function requestModel(
  entry: ProviderInstanceConfigEntry,
  name: string,
  profile: ResolvedModelProfile | undefined,
): ProviderRequestModel {
  const protocol = entry.manualModels?.find((model) => model.name === name)?.protocol;
  return { name, profile, ...(protocol !== undefined ? { protocol } : {}) };
}

function requireLanguageModel(instanceId: string, profile: ResolvedModelProfile | undefined): void {
  // Manual chat endpoints can lack a profile. An explicit empty list grants no operations.
  if (profile && !profile.capabilities.includes("languageModel")) {
    throw new ProviderCapabilityUnsupportedError(instanceId, "languageModel");
  }
}

export interface RegistryStreamChatTurnRequest {
  /** Reuse the resolved model from the source request when sampling its isolated branch. */
  resolvedModel?: { profile: ResolvedModelProfile | undefined; knobs: EffectiveModelKnobs };
  onResolvedModel?: (model: {
    profile: ResolvedModelProfile | undefined;
    knobs: EffectiveModelKnobs;
  }) => void;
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
  signal?: AbortSignal;
}

export interface RegistryModelCapabilityRequest extends Omit<
  ProviderModelCapabilityRequest,
  "signal" | "profile"
> {
  instanceId: string;
  capability: string;
  ownerExtensionId: string;
  signal?: AbortSignal;
}

export interface RefreshCatalogOptions {
  force?: boolean;
  /** Keep inspections on the last snapshot without publishing transient progress. */
  silent?: boolean;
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
  readonly lifecycleSignal: AbortSignal;
  readonly extensionIdSnapshot: string;
  readonly providerSnapshot: string;
  readonly configSnapshot: JsonObject;
  readonly credentialsSnapshot: ProviderInstanceConfigEntry["credentials"];
  unlinkLifecycle: () => void;
  activeOperations: number;
  retired: boolean;
  finalizePromise?: Promise<void>;
}

interface PendingCatalogRefresh {
  readonly epoch: number;
  readonly controller: AbortController;
  promise: Promise<ProviderModelArchiveRecord | undefined>;
  activeWaiters: number;
  settled: boolean;
  readonly silent: boolean;
  observedRefreshing: boolean;
}

interface RecordedActivationFailure {
  configHash: string;
  installedAtUnixMs: number;
  reason: ProviderInstanceUnavailableReason;
  detail?: string;
}

function findMissingDeclaredCapabilities(
  contribution: HostExtensionProviderContribution,
  instance: ProviderInstance,
): string[] {
  const missing: string[] = [];
  for (const id of Object.keys(contribution.modelCapabilities ?? {})) {
    if (typeof instance.modelCapabilities?.[id]?.invoke !== "function") missing.push(id);
  }
  for (const capability of contribution.capabilities) {
    switch (capability) {
      case "harness":
        if (typeof instance.harness?.runTurn !== "function") missing.push(capability);
        break;
      case "chat":
        if (typeof instance.chat?.streamTurn !== "function") missing.push(capability);
        break;
      case "jsonSchema":
        if (typeof instance.jsonSchema?.generate !== "function") missing.push(capability);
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

type CredentialOwner = Pick<ProviderInstanceConfigEntry, "id" | "credentials"> &
  Partial<Pick<ProviderInstanceConfigEntry, "extensionId" | "provider">>;

type TokenDelegate = (
  entry: CredentialOwner,
  slot: string,
) => ((rejectedToken?: string) => Promise<string>) | undefined;

let tokenDelegate: TokenDelegate | undefined;

/** Installed only by a host that owns delegated slots, before starting its daemon. */
export function configureProviderTokenDelegate(delegate: TokenDelegate): void {
  tokenDelegate = delegate;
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
  private readonly onCatalogChanged: ((event: ProviderCatalogChangedEvent) => void) | undefined;

  private readonly liveInstances = new Map<string, CachedInstanceEntry>();
  private readonly retiredInstances = new Set<CachedInstanceEntry>();
  private readonly entryByInstance = new WeakMap<ProviderInstance, CachedInstanceEntry>();
  private readonly pendingActivations = new Map<string, Promise<LiveProviderInstanceHandle>>();
  private readonly pendingCatalogRefreshes = new Map<string, PendingCatalogRefresh>();
  private readonly instanceEpochs = new Map<string, number>();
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
    this.onCatalogChanged = options.onCatalogChanged;
    this.instanceReservations = new ProviderInstanceIdReservations(this.now);
  }

  private getInstanceEpoch(instanceId: string): number {
    return this.instanceEpochs.get(instanceId) ?? 0;
  }

  private bumpInstanceEpoch(instanceId: string): number {
    const next = this.getInstanceEpoch(instanceId) + 1;
    this.instanceEpochs.set(instanceId, next);
    this.pendingCatalogRefreshes.delete(instanceId);
    return next;
  }

  /** Atomically invalidates in-flight refreshes and deletes the persisted archive for `instanceId`. */
  async deleteInstanceArchive(instanceId: string): Promise<void> {
    this.bumpInstanceEpoch(instanceId);
    await this.withArchiveWriteLock(instanceId, async () => {
      await this.archive.delete(instanceId);
    });
  }

  /** Lists all provider contributions from installed enabled extensions with zero JS activation. */
  async listContributions(locale?: string): Promise<ProviderContributionSummary[]> {
    return listProviderContributions(this.extensionManager, locale ? { locale } : undefined);
  }

  private async inspectEntry(
    entry: ProviderInstanceConfigEntry,
    extFromList: HostInstalledExtension | undefined,
    defaultDisplayNames: ReadonlyMap<string, string>,
    installed: ReadonlyMap<string, HostInstalledExtension>,
    exactModelId?: string,
  ): Promise<InspectedProviderInstance> {
    const enabled = entry.enabled !== false;
    const resolution = resolveProviderContributionFromExtension(
      extFromList,
      entry.extensionId,
      entry.provider,
    );
    const ext = resolution.extension;
    const contribution = resolution.contribution;

    const configErrors = contribution?.configSchema
      ? validateProviderConfigAgainstSchema(contribution.configSchema, entry.config)
      : [];

    const configHash = computeInstanceConfigHash(entry);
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

    let fingerprint: string | undefined;
    let credentialsConfigured = false;
    if (contribution) {
      const resolvedCreds = this.resolveInstanceCredentials(entry, contribution);
      fingerprint = resolvedCreds.fingerprint;
      credentialsConfigured = resolvedCreds.credentialsConfigured;
    }

    const [contributionSummary, archiveRecord] = await Promise.all([
      ext && contribution
        ? buildProviderContributionSummary(
            ext,
            contribution,
            defaultDisplayNames.get(`${ext.id}\0${contribution.id}`) ?? contribution.displayName,
            installed,
          )
        : Promise.resolve(undefined),
      this.archive.read(entry.id, fingerprint, configHash),
    ]);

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
    const supportsCatalog = contribution?.models.catalog === true;

    const modelInput = {
      entry,
      ...(archiveRecord !== undefined ? { archiveRecord } : {}),
      ...(describeModel !== undefined ? { describeModel } : {}),
      supportsCatalog,
      harness: contribution?.capabilities.includes("harness") === true,
    };
    let models: EffectiveProviderModel[];
    if (exactModelId === undefined) {
      models = resolveEffectiveProviderModels(modelInput);
    } else {
      // Each matching instance may have a different prefix when IDs contain "::".
      const prefix = `${entry.id}::`;
      const model = exactModelId.startsWith(prefix)
        ? resolveEffectiveProviderModel(modelInput, exactModelId.slice(prefix.length))
        : undefined;
      models = model ? [model] : [];
    }

    const modelCapabilities = contributionSummary?.modelCapabilities;
    const available = new Set(modelCapabilities?.map(({ id }) => id));
    for (const model of models) {
      // Preserve an explicit empty capability list when a pure operation is disabled.
      // Missing profile metadata, by contrast, supports manual chat endpoints.
      if (model.profile?.capabilities) {
        model.profile = {
          ...model.profile,
          capabilities: model.profile.capabilities.filter((id) =>
            isCoreModelCapability(id)
              ? id !== "languageModel" ||
                contribution?.capabilities.includes("chat") ||
                contribution?.capabilities.includes("harness")
              : available.has(id),
          ),
        };
      }
    }

    let catalog: ProviderCatalogStatus | undefined;
    if (supportsCatalog) {
      const pendingRefresh = this.pendingCatalogRefreshes.get(entry.id);
      const refreshing = pendingRefresh !== undefined && !pendingRefresh.silent;
      if (refreshing) {
        pendingRefresh.observedRefreshing = true;
      }
      if (!archiveRecord) {
        catalog = {
          state: refreshing ? "loading" : "unloaded",
          refreshing,
        };
      } else {
        catalog = {
          state: archiveRecord.models.length > 0 ? "ready" : "empty",
          refreshing,
          fetchedAtUnixMs: archiveRecord.fetchedAtUnixMs,
          stale: !this.archive.isFresh(archiveRecord, this.now()),
        };
      }
    }

    return {
      id: entry.id,
      extensionId: entry.extensionId,
      provider: entry.provider,
      ...(entry.label !== undefined ? { label: entry.label } : {}),
      enabled,
      status,
      ...(unavailableReason !== undefined ? { unavailableReason } : {}),
      ...(unavailableDetail !== undefined ? { unavailableDetail } : {}),
      ...(contributionSummary !== undefined ? { contribution: contributionSummary } : {}),
      ...(modelCapabilities ? { modelCapabilities } : {}),
      credentialsConfigured,
      configErrors,
      models,
      ...(catalog !== undefined ? { catalog } : {}),
    };
  }

  /**
   * Statically inspects a single configured instance by `instanceId` with zero extension JS
   * activation. Returns `undefined` when `instanceId` is not present in `config.providers`.
   */
  async inspectInstance(
    config: ExtensionSpiritConfigCore,
    instanceId: string,
    locale?: string,
  ): Promise<InspectedProviderInstance | undefined> {
    const entry = config.providers.find((candidate) => candidate.id === instanceId);
    if (!entry) {
      return undefined;
    }

    const skipDefaultLocaleScan = isExplicitEnglishProviderLocale(locale);
    const [localizedExt, defaultLocaleExt] = skipDefaultLocaleScan
      ? [await this.extensionManager.get(entry.extensionId, { locale: locale! }), undefined]
      : await Promise.all([
          this.extensionManager.get(entry.extensionId, locale ? { locale } : undefined),
          this.extensionManager.get(entry.extensionId, { locale: "en" }),
        ]);

    const defaultDisplayNames = new Map<string, string>();
    if (defaultLocaleExt) {
      for (const provider of defaultLocaleExt.manifest.contributes?.providers ?? []) {
        defaultDisplayNames.set(`${defaultLocaleExt.id}\0${provider.id}`, provider.displayName);
      }
    }

    const ownerIds = new Set(
      Object.values(
        localizedExt?.manifest.contributes?.providers?.find(
          (provider) => provider.id === entry.provider,
        )?.modelCapabilities ?? {},
      ).map(({ extensionId }) => extensionId),
    );
    const installed = new Map<string, HostInstalledExtension>();
    await Promise.all(
      Array.from(ownerIds, async (id) => {
        const owner =
          id === localizedExt?.id
            ? localizedExt
            : await this.extensionManager.get(id, locale ? { locale } : undefined);
        if (owner) installed.set(id, owner);
      }),
    );
    return this.inspectEntry(entry, localizedExt, defaultDisplayNames, installed);
  }

  /**
   * Statically inspects every configured instance in `config.providers` with zero extension JS
   * activation. Unavailable extensions/contributions are tolerated and reported with reasons.
   * An exact model ID narrows each instance's models while preserving its catalog state.
   */
  async inspectInstances(
    config: ExtensionSpiritConfigCore,
    locale?: string,
    options?: { exactModelId: string },
  ): Promise<InspectedProviderInstance[]> {
    if (config.providers.length === 0) {
      return [];
    }

    const skipDefaultLocaleScan = isExplicitEnglishProviderLocale(locale);
    const [installedList, defaultLocaleList] = skipDefaultLocaleScan
      ? [await this.extensionManager.list({ locale: locale! }), undefined]
      : await Promise.all([
          this.extensionManager.list(locale ? { locale } : undefined),
          this.extensionManager.list({ locale: "en" }),
        ]);

    const installedById = new Map<string, HostInstalledExtension>(
      installedList.map((ext) => [ext.id, ext]),
    );
    const defaultDisplayNames = new Map<string, string>();
    if (defaultLocaleList !== undefined) {
      for (const ext of defaultLocaleList) {
        for (const provider of ext.manifest.contributes?.providers ?? []) {
          defaultDisplayNames.set(`${ext.id}\0${provider.id}`, provider.displayName);
        }
      }
    }

    return Promise.all(
      config.providers.map((entry) =>
        this.inspectEntry(
          entry,
          installedById.get(entry.extensionId),
          defaultDisplayNames,
          installedById,
          options?.exactModelId,
        ),
      ),
    );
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

    const startEpoch = this.getInstanceEpoch(instanceId);
    const resolution = await tryResolveProviderContribution(this.extensionManager, {
      extensionId: entry.extensionId,
      providerId: entry.provider,
    });
    if (!resolution.ok) {
      if (
        (resolution.reason === "extension-disabled" || resolution.reason === "extension-missing") &&
        this.liveInstances.get(instanceId)?.extensionIdSnapshot === entry.extensionId
      ) {
        await this.retireCachedInstance(instanceId, { abortInFlight: true });
      }
      throw new ProviderInstanceUnavailableError(instanceId, resolution.reason, resolution.detail);
    }
    const { extension: ext, contribution } = resolution;
    if (this.getInstanceEpoch(instanceId) !== startEpoch) {
      throw new ProviderInstanceUnavailableError(
        instanceId,
        "activation-failed",
        `Provider instance "${instanceId}" was disposed during activation.`,
      );
    }

    // Hot-path: reuse live cached instance without schema validation, SHA-256 config hashing,
    // or re-activation when extension install epoch and connection identity/config/credentials
    // are unchanged and the extension lifecycle signal is still live.
    const fastCached = this.liveInstances.get(instanceId);
    if (
      fastCached &&
      !fastCached.retired &&
      !fastCached.controller.signal.aborted &&
      !fastCached.lifecycleSignal.aborted &&
      fastCached.handle.installedAtUnixMs === ext.installedAtUnixMs &&
      fastCached.extensionIdSnapshot === entry.extensionId &&
      fastCached.providerSnapshot === entry.provider &&
      deepEqualJson(fastCached.configSnapshot, entry.config) &&
      deepEqualJson(fastCached.credentialsSnapshot ?? {}, entry.credentials ?? {})
    ) {
      if (fastCached.handle.entry !== entry) {
        fastCached.handle = { ...fastCached.handle, entry };
      }
      return fastCached.handle;
    }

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
      await this.retireCachedInstance(instanceId, { abortInFlight: false });
      if (this.getInstanceEpoch(instanceId) !== startEpoch) {
        throw new ProviderInstanceUnavailableError(
          instanceId,
          "activation-failed",
          `Provider instance "${instanceId}" was disposed during activation.`,
        );
      }
    }

    const pendingKey = `${instanceId}\0${configHash}\0${ext.installedAtUnixMs}\0${startEpoch}`;
    const existingPending = this.pendingActivations.get(pendingKey);
    if (existingPending) {
      // Activation is shared by connection, but model protocols belong to the caller's snapshot.
      return { ...(await existingPending), entry };
    }

    const activationTask = this.activateInstanceInner(
      entry,
      ext,
      contribution,
      configHash,
      startEpoch,
    );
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
    startEpoch: number,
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
      if (this.getInstanceEpoch(entry.id) === startEpoch) {
        this.activationFailures.set(entry.id, {
          configHash,
          installedAtUnixMs: ext.installedAtUnixMs,
          reason: "activation-failed",
          detail,
        });
      }
      throw new ProviderInstanceUnavailableError(entry.id, "activation-failed", detail, {
        cause: error,
      });
    }

    if (this.getInstanceEpoch(entry.id) !== startEpoch) {
      throw new ProviderInstanceUnavailableError(
        entry.id,
        "activation-failed",
        `Provider instance "${entry.id}" was disposed during activation.`,
      );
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

    const configSnapshot = structuredClone(entry.config);
    const credentialsSnapshot =
      entry.credentials !== undefined ? structuredClone(entry.credentials) : undefined;
    const credentials = this.createScopedCredentialsAccessor(entry, contribution);
    const ctx: ProviderInstanceContext = {
      instanceId: entry.id,
      config: structuredClone(configSnapshot),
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
      if (this.getInstanceEpoch(entry.id) === startEpoch) {
        this.activationFailures.set(entry.id, {
          configHash,
          installedAtUnixMs: ext.installedAtUnixMs,
          reason: "activation-failed",
          detail,
        });
      }
      throw new ProviderInstanceUnavailableError(entry.id, "activation-failed", detail, {
        cause: error,
      });
    }

    if (this.getInstanceEpoch(entry.id) !== startEpoch) {
      unlinkLifecycle();
      controller.abort();
      try {
        await instance.dispose?.();
      } catch {
        // Ignore cleanup errors when instance was disposed during activation.
      }
      throw new ProviderInstanceUnavailableError(
        entry.id,
        "activation-failed",
        `Provider instance "${entry.id}" was disposed during activation.`,
      );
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
      lifecycleSignal: activated.lifecycleSignal,
      extensionIdSnapshot: entry.extensionId,
      providerSnapshot: entry.provider,
      configSnapshot,
      credentialsSnapshot,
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
    entry: CredentialOwner,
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
      ...(tokenDelegate && {
        getAccessToken: async (slot: string, rejectedToken?: string) => {
          assertSlot(slot);
          const resolve = tokenDelegate?.(entry, slot);
          return resolve?.(rejectedToken);
        },
      }),
      get: async (slot) => {
        assertSlot(slot);
        if (tokenDelegate?.(entry, slot)) return undefined;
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
          let previousFingerprint: string | undefined;
          const updated = await updateProviderCredentialSlotLocked(
            this.spiritDataDir,
            entry.id,
            slot,
            async (current) => {
              if (current !== undefined && current.trim().length > 0) {
                previousFingerprint = this.computeInstanceCredentialFingerprint(
                  entry,
                  contribution,
                );
              }
              return updater(current);
            },
            {
              // Rotating an inherited refresh token could invalidate the original profile's session.
              localOnly: true,
              ...(this.keyringStoreOverride !== undefined
                ? { store: this.keyringStoreOverride }
                : {}),
            },
          );
          if (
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
                    ...(existing.configHash !== undefined
                      ? { configHash: existing.configHash }
                      : {}),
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

  private resolveInstanceCredentials(
    entry: Pick<ProviderInstanceConfigEntry, "id" | "credentials">,
    contribution: Pick<HostExtensionProviderContribution, "credentialSlots">,
  ): { fingerprint: string; credentialsConfigured: boolean } {
    const values: Record<string, string | undefined> = {};
    let credentialsConfigured = true;
    const resolveOptions =
      this.envOverride !== undefined || this.keyringStoreOverride !== undefined
        ? {
            ...(this.envOverride !== undefined ? { env: this.envOverride } : {}),
            ...(this.keyringStoreOverride !== undefined
              ? { store: this.keyringStoreOverride }
              : {}),
          }
        : undefined;
    for (const slot of contribution.credentialSlots) {
      const resolved = resolveProviderCredentialSlot(
        entry.id,
        slot.key,
        entry.credentials?.[slot.key],
        resolveOptions,
      );
      values[slot.key] = resolved;
      if (slot.required !== false && resolved === undefined) {
        credentialsConfigured = false;
      }
    }
    return {
      fingerprint: computeCredentialFingerprint(values),
      credentialsConfigured,
    };
  }

  /** Computes the credential fingerprint for an instance across its declared slots (0 activation). */
  computeInstanceCredentialFingerprint(
    entry: Pick<ProviderInstanceConfigEntry, "id" | "credentials">,
    contribution: Pick<HostExtensionProviderContribution, "credentialSlots">,
  ): string {
    return this.resolveInstanceCredentials(entry, contribution).fingerprint;
  }

  private async resolveEffectiveModelForExecution(
    config: ExtensionSpiritConfigCore,
    handle: LiveProviderInstanceHandle,
    modelName: string,
    signal?: AbortSignal,
  ): Promise<EffectiveProviderModel> {
    const fingerprint = this.computeInstanceCredentialFingerprint(
      handle.entry,
      handle.contribution,
    );
    let archiveRecord = await this.archive.read(handle.instanceId, fingerprint, handle.configHash);
    const supportsCatalog = handle.contribution.models.catalog;
    const describeModel = handle.instance.describeModel?.bind(handle.instance);

    let effective = resolveEffectiveProviderModel(
      {
        entry: handle.entry,
        harness: handle.contribution.capabilities.includes("harness"),
        ...(archiveRecord !== undefined ? { archiveRecord } : {}),
        ...(describeModel !== undefined ? { describeModel } : {}),
        supportsCatalog,
      },
      modelName,
    );

    if (!effective && supportsCatalog && archiveRecord === undefined) {
      archiveRecord = await this.refreshCatalog(config, handle.instanceId, {
        throwOnError: true,
        ...(signal !== undefined ? { signal } : {}),
      });
      effective = resolveEffectiveProviderModel(
        {
          entry: handle.entry,
          harness: handle.contribution.capabilities.includes("harness"),
          ...(archiveRecord !== undefined ? { archiveRecord } : {}),
          ...(describeModel !== undefined ? { describeModel } : {}),
          supportsCatalog,
        },
        modelName,
      );
    }

    if (!effective) {
      throw new ProviderModelNotFoundError(handle.instanceId, modelName);
    }
    return effective;
  }

  private async resolveModelAndKnobs(
    config: ExtensionSpiritConfigCore,
    handle: LiveProviderInstanceHandle,
    modelName: string,
    options: {
      lastInputTokens?: number;
      knobsOverride?: ModelKnobSelection;
      signal?: AbortSignal;
    } = {},
  ): Promise<{
    profile: ResolvedModelProfile | undefined;
    knobs: EffectiveModelKnobs;
  }> {
    const effective = await this.resolveEffectiveModelForExecution(
      config,
      handle,
      modelName,
      options.signal,
    );

    const knobs = resolveEffectiveKnobs({
      profile: effective.profile,
      selection: options.knobsOverride ?? effective.preferences,
      ...(options.lastInputTokens !== undefined
        ? { lastInputTokens: options.lastInputTokens }
        : {}),
    });

    return { profile: effective.profile, knobs };
  }

  async runHarnessTurn(
    config: ExtensionSpiritConfigCore,
    instanceId: string,
    request: Omit<HarnessTurnRequest, "emit" | "requestPermission"> & {
      requestPermission(
        tool: import("@spiritagent/provider").HarnessTool,
        presentation?: ReturnType<typeof harnessToolPresentation>,
      ): ReturnType<HarnessTurnRequest["requestPermission"]>;
      emit(event: HarnessEvent, presentation?: ReturnType<typeof harnessToolPresentation>): void;
    },
  ): Promise<import("@spiritagent/provider").HarnessTurnResult> {
    const handle = await this.getInstance(config, instanceId);
    if (!handle.instance.harness)
      throw new ProviderCapabilityUnsupportedError(instanceId, "harness");
    const release = this.acquireOperation(handle.instance);
    try {
      const signal = combineSignals(handle.signal, request.signal);
      signal.throwIfAborted();
      return await handle.instance.harness.runTurn({
        ...request,
        signal,
        lifetime: combineSignals(handle.signal, request.lifetime),
        requestPermission(tool) {
          return request.requestPermission(
            tool,
            harnessToolPresentation(tool, handle.contribution.builtinTools),
          );
        },
        emit(event) {
          request.emit(
            event,
            event.type === "tool"
              ? harnessToolPresentation(event.tool, handle.contribution.builtinTools)
              : undefined,
          );
        },
      });
    } finally {
      release();
    }
  }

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
      const { profile, knobs } =
        request.resolvedModel ??
        (await this.resolveModelAndKnobs(config, handle, request.modelName, {
          ...(request.lastInputTokens !== undefined
            ? { lastInputTokens: request.lastInputTokens }
            : {}),
          ...(request.knobsOverride !== undefined ? { knobsOverride: request.knobsOverride } : {}),
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        }));

      requireLanguageModel(request.instanceId, profile);
      const signal = combineSignals(handle.signal, request.signal);
      request.onResolvedModel?.({ profile, knobs });
      const messages = isolateHistoryProviderState(request.messages, request.instanceId);

      try {
        const iterable = handle.instance.chat.streamTurn({
          purpose: request.purpose,
          model: requestModel(handle.entry, request.modelName, profile),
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

        for await (const event of decorateProviderBuiltinToolStream(
          iterable,
          handle.contribution.builtinTools,
        )) {
          yield event;
        }
      } catch (error) {
        yield { type: "error", error: toBoundaryProviderError(error, signal) };
      }
    } finally {
      releaseOperation();
    }
  }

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
      const { profile, knobs } = await this.resolveModelAndKnobs(
        config,
        handle,
        request.modelName,
        {
          ...(request.lastInputTokens !== undefined
            ? { lastInputTokens: request.lastInputTokens }
            : {}),
          ...(request.knobsOverride !== undefined ? { knobsOverride: request.knobsOverride } : {}),
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        },
      );

      requireLanguageModel(request.instanceId, profile);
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
        model: requestModel(handle.entry, request.modelName, profile),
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

  async invokeModelCapability(
    config: ExtensionSpiritConfigCore,
    request: RegistryModelCapabilityRequest,
  ): Promise<ProviderGeneratedMediaItem[]> {
    const { instanceId, capability, ownerExtensionId, signal: callerSignal, ...input } = request;
    callerSignal?.throwIfAborted();
    const handle = await this.getInstance(config, instanceId);
    const operation = handle.instance.modelCapabilities?.[capability];
    const binding = handle.contribution.modelCapabilities?.[capability];
    if (!operation || binding?.extensionId !== ownerExtensionId) {
      throw new ProviderCapabilityUnsupportedError(instanceId, capability);
    }
    const releaseOperation = this.acquireOperation(handle.instance);
    try {
      const signal = combineSignals(handle.signal, callerSignal);
      const model = await this.resolveEffectiveModelForExecution(
        config,
        handle,
        input.model,
        signal,
      );
      const owner = await this.extensionManager.get(ownerExtensionId);
      const declared = resolveProviderModelCapability(capability, binding, owner);
      const definition = declared && resolveModelOperations(model.profile, [declared])[0];
      if (!definition || !model.profile) {
        throw new ProviderCapabilityUnsupportedError(instanceId, capability);
      }
      validateModelCapabilityOptions(definition, input.options);
      if (input.references.length > (definition.referenceImages?.maxItems ?? 0)) {
        throw new Error(`Too many reference images for ${capability}.`);
      }
      signal.throwIfAborted();
      try {
        return await operation.invoke({ ...input, profile: model.profile, signal });
      } catch (error) {
        if (isProviderContractError(error)) throw error;
        throw new ProviderContractError(toBoundaryProviderError(error, signal), { cause: error });
      }
    } finally {
      releaseOperation();
    }
  }

  /**
   * Refreshes an instance's persisted model profile archive with per-instance concurrent
   * deduplication and epoch-based staleness protection. NEVER writes back to `config.json`.
   * Falls back to a stale archive on network/offline errors unless `throwOnError` is true.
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

    const startEpoch = this.getInstanceEpoch(instanceId);
    const resolution = await tryResolveProviderContribution(this.extensionManager, {
      extensionId: entry.extensionId,
      providerId: entry.provider,
    });
    if (this.getInstanceEpoch(instanceId) !== startEpoch) {
      return undefined;
    }
    if (!resolution.ok || !resolution.contribution.models.catalog) {
      return undefined;
    }
    const { contribution } = resolution;

    const fingerprint = this.computeInstanceCredentialFingerprint(entry, contribution);
    const configHash = computeInstanceConfigHash(entry);
    const existing = await this.archive.read(instanceId, fingerprint, configHash);
    if (this.getInstanceEpoch(instanceId) !== startEpoch) {
      return undefined;
    }
    if (!options.force && existing && this.archive.isFresh(existing, this.now())) {
      return existing;
    }

    if (options.signal?.aborted) {
      const abortError = new ProviderContractError(
        toBoundaryProviderError(options.signal.reason, options.signal),
        { cause: options.signal.reason },
      );
      this.log.warn("Provider catalog refresh failed; keeping stale archive if available.", {
        instanceId,
        message: abortError.message,
      });
      if (options.throwOnError) {
        throw abortError;
      }
      return this.getInstanceEpoch(instanceId) === startEpoch ? existing : undefined;
    }

    const existingPending = this.pendingCatalogRefreshes.get(instanceId);
    let pendingEntry: PendingCatalogRefresh;
    if (
      existingPending &&
      existingPending.epoch === startEpoch &&
      !existingPending.controller.signal.aborted
    ) {
      pendingEntry = existingPending;
    } else {
      const sharedController = new AbortController();
      const createdEntry: PendingCatalogRefresh = {
        epoch: startEpoch,
        controller: sharedController,
        promise: Promise.resolve(undefined),
        activeWaiters: 0,
        settled: false,
        silent: options.silent === true,
        observedRefreshing: false,
      };
      this.pendingCatalogRefreshes.set(instanceId, createdEntry);
      const created = (async (): Promise<ProviderModelArchiveRecord | undefined> => {
        let changedEvent: ProviderCatalogChangedEvent | undefined;
        let written: ProviderModelArchiveRecord | undefined;
        try {
          const handle = await this.getInstance(config, instanceId);
          if (this.getInstanceEpoch(instanceId) !== startEpoch || handle.signal.aborted) {
            return undefined;
          }
          if (!handle.instance.catalog) {
            return undefined;
          }
          const onHandleAbort = () => {
            if (!sharedController.signal.aborted) {
              sharedController.abort(handle.signal.reason);
            }
          };
          handle.signal.addEventListener("abort", onHandleAbort, { once: true });
          let models: ModelProfile[];
          try {
            if (sharedController.signal.aborted) {
              throw new ProviderContractError(
                toBoundaryProviderError(sharedController.signal.reason, sharedController.signal),
                { cause: sharedController.signal.reason },
              );
            }
            models = await handle.instance.catalog.list(sharedController.signal);
          } catch (error) {
            if (isProviderContractError(error)) {
              throw error;
            }
            throw new ProviderContractError(
              toBoundaryProviderError(error, sharedController.signal),
              {
                cause: error,
              },
            );
          } finally {
            handle.signal.removeEventListener("abort", onHandleAbort);
          }
          if (!Array.isArray(models)) {
            throw new ProviderContractError({
              kind: "server",
              retryable: true,
              message: `Provider "${entry.provider}" catalog.list() must return an array of model profiles.`,
            });
          }

          written = await this.withArchiveWriteLock(entry.id, async () => {
            // Discard stale refresh results if the instance was reconnected, updated, disabled,
            // or disconnected while catalog.list() was in flight.
            if (this.getInstanceEpoch(entry.id) !== startEpoch || handle.signal.aborted) {
              return undefined;
            }
            const latestFingerprint = this.computeInstanceCredentialFingerprint(
              entry,
              contribution,
            );
            const previous = await this.archive.read(entry.id, latestFingerprint, configHash);
            const fetchedAtUnixMs = this.now();
            const ttlMs = parseCatalogTtlMs(contribution.catalogTtl);
            const changed = previous === undefined || !deepEqualJson(previous.models, models);
            if (
              createdEntry.silent &&
              !changed &&
              previous.ttlMs === ttlMs &&
              this.archive.isFresh(previous, fetchedAtUnixMs)
            ) {
              return previous;
            }
            const nextRecord = await this.archive.write({
              instanceId: entry.id,
              extensionId: entry.extensionId,
              provider: entry.provider,
              fetchedAtUnixMs,
              credentialFingerprint: latestFingerprint,
              configHash,
              ttlMs,
              models,
            });
            if (changed) {
              changedEvent = {
                instanceId: entry.id,
                extensionId: entry.extensionId,
                provider: entry.provider,
                fetchedAtUnixMs,
                modelCount: nextRecord.models.length,
              };
            }
            return nextRecord;
          });
          return written;
        } finally {
          createdEntry.settled = true;
          if (this.pendingCatalogRefreshes.get(instanceId) === createdEntry) {
            this.pendingCatalogRefreshes.delete(instanceId);
          }
          const notifyEvent =
            changedEvent ??
            (createdEntry.observedRefreshing && this.getInstanceEpoch(entry.id) === startEpoch
              ? {
                  instanceId: entry.id,
                  extensionId: entry.extensionId,
                  provider: entry.provider,
                  fetchedAtUnixMs:
                    written?.fetchedAtUnixMs ?? existing?.fetchedAtUnixMs ?? this.now(),
                  modelCount: written?.models.length ?? existing?.models.length ?? 0,
                }
              : undefined);
          if (notifyEvent) {
            try {
              this.onCatalogChanged?.(notifyEvent);
            } catch (error) {
              this.log.warn("Provider onCatalogChanged listener failed.", {
                instanceId,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }
      })();

      createdEntry.promise = created;
      pendingEntry = createdEntry;
    }

    pendingEntry.activeWaiters += 1;
    let waiterDetached = false;
    const detachWaiter = (aborted: boolean) => {
      if (waiterDetached) {
        return;
      }
      waiterDetached = true;
      pendingEntry.activeWaiters = Math.max(0, pendingEntry.activeWaiters - 1);
      if (
        aborted &&
        pendingEntry.activeWaiters === 0 &&
        !pendingEntry.settled &&
        !pendingEntry.controller.signal.aborted
      ) {
        pendingEntry.controller.abort(options.signal?.reason);
        if (this.pendingCatalogRefreshes.get(instanceId) === pendingEntry) {
          this.pendingCatalogRefreshes.delete(instanceId);
        }
      }
    };

    const awaitWithCallerSignal = (): Promise<ProviderModelArchiveRecord | undefined> => {
      const callerSignal = options.signal;
      if (!callerSignal) {
        return pendingEntry.promise.finally(() => {
          detachWaiter(false);
        });
      }
      return new Promise<ProviderModelArchiveRecord | undefined>((resolve, reject) => {
        const onAbort = () => {
          detachWaiter(true);
          reject(
            new ProviderContractError(toBoundaryProviderError(callerSignal.reason, callerSignal), {
              cause: callerSignal.reason,
            }),
          );
        };
        if (callerSignal.aborted) {
          onAbort();
          return;
        }
        callerSignal.addEventListener("abort", onAbort, { once: true });
        pendingEntry.promise.then(
          (value) => {
            callerSignal.removeEventListener("abort", onAbort);
            detachWaiter(false);
            resolve(value);
          },
          (error) => {
            callerSignal.removeEventListener("abort", onAbort);
            detachWaiter(false);
            reject(error);
          },
        );
      });
    };

    try {
      const refreshed = await awaitWithCallerSignal();
      if (refreshed !== undefined) {
        return refreshed;
      }
      return this.getInstanceEpoch(instanceId) === startEpoch ? existing : undefined;
    } catch (error) {
      this.log.warn("Provider catalog refresh failed; keeping stale archive if available.", {
        instanceId,
        message: error instanceof Error ? error.message : String(error),
      });
      if (options.throwOnError) {
        throw error;
      }
      return this.getInstanceEpoch(instanceId) === startEpoch ? existing : undefined;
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
  ): Promise<void | ProviderConnectionResult> {
    const handle = await this.getInstance(config, instanceId);
    const combined = combineSignals(handle.signal, signal);
    if (handle.instance.testConnection) {
      return handle.instance.testConnection(combined);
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

  private async retireCachedInstance(
    instanceId: string,
    options: { abortInFlight?: boolean } = {},
  ): Promise<void> {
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
    this.bumpInstanceEpoch(instanceId);
    this.activationFailures.delete(instanceId);
    await this.retireCachedInstance(instanceId, options);
  }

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
