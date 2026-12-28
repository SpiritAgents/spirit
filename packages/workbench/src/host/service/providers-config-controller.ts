import { isProviderModelReady } from "@spiritagent/api/provider-readiness";
import {
  findProviderEntry,
  isEmptyModelRef,
  modelRefKey,
  modelRefsEqual,
} from "@spiritagent/config";
import type {
  DesktopSnapshot,
  ModelRef,
  ProviderAuthBeginRequest,
  ProviderAuthBeginResponse,
  ProviderAuthCancelRequest,
  ProviderAuthCancelResponse,
  ProviderAuthPollRequest,
  ProviderAuthPollResponse,
  ProviderConnectRequest,
  ProviderConnectResponse,
  ProviderDisconnectRequest,
  ProviderDisconnectResponse,
  ProviderInspectedModelDto,
  ProviderListCatalogRequest,
  ProviderListCatalogResponse,
  ProviderListInstancesRequest,
  ProviderListInstancesResponse,
  ProviderManualModelsAddRequest,
  ProviderManualModelsAddResponse,
  ProviderManualModelsReplaceRequest,
  ProviderManualModelsRemoveRequest,
  ProviderManualModelsReplaceResponse,
  ProviderManualModelsRemoveResponse,
  ProviderModelsListRequest,
  ProviderModelsListResponse,
  ProviderModelsRefreshRequest,
  ProviderModelsRefreshResponse,
  ProviderModelsUpdatePreferencesRequest,
  ProviderModelsUpdatePreferencesResponse,
  SyncLocaleRequest,
  UpdateConfigRequest,
} from "@spiritagent/api/types";
import i18n from "@spiritagent/i18n/host";
import { resolveEffectivePaneActiveModel } from "@spiritagent/sessions/host/active-model-sync";
import {
  updateConfigCommand,
  type HostModelCommandContext,
} from "@spiritagent/sessions/host/host-model-commands";
import {
  onSharedDesktopServerClientConnected,
  sharedDesktopServerClient,
} from "@spiritagent/sessions/host/remote-runtime";
import type { ServerRpcClient } from "@spiritagent/sessions/host/server-connector";
import {
  deferRuntimeRefreshWhileBusy,
  type SessionBundle,
} from "@spiritagent/sessions/host/session-bundle";
import { loadConfig, spiritDataDir } from "@spiritagent/sessions/host/storage";
import {
  buildContextUsagePercent,
  type ContextUsageModelProfile,
} from "@spiritagent/sessions/lib/context-usage";

import type { WorkbenchServiceContext } from "./service-context.js";

const PROVIDER_CHANGED_NOTIFICATION = "provider.changed";
const PROVIDER_LIST_INSTANCES_CACHE_TTL_MS = 5_000;

type LocalMutationNotificationReason = "config" | "auth";
type BufferedProviderChangedNotification = {
  reason: LocalMutationNotificationReason;
  instanceId?: string;
};
type ModelsRefreshTracker = {
  catalogApplied: boolean;
  catalogSyncPromise?: Promise<void>;
};

function parseProviderChangedNotification(
  params: unknown,
): { reason: "config" | "catalog" | "auth"; instanceId?: string } | undefined {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return undefined;
  }
  const record = params as Record<string, unknown>;
  const reason = record["reason"];
  if (reason !== "config" && reason !== "catalog" && reason !== "auth") {
    return undefined;
  }
  const rawInstanceId = record["instanceId"];
  const instanceId =
    typeof rawInstanceId === "string" && rawInstanceId.trim().length > 0
      ? rawInstanceId.trim()
      : undefined;
  return {
    reason,
    ...(instanceId !== undefined ? { instanceId } : {}),
  };
}

export class ProvidersConfigController {
  private readonly modelContextLengthsByRef = new Map<string, number>();
  private readonly contextUsageCatalogAttempted = new Set<string>();
  private contextUsageCatalogRefreshInFlight: Promise<void> | null = null;
  private pendingContextUsageCatalogRefresh:
    | {
        bundle: SessionBundle;
        usage: { inputTokens: number };
        activeModel: ContextUsageModelProfile;
      }
    | undefined;
  private providerRevisionValue = 0;
  private providerInstancesCacheEpoch = 0;
  private readinessRefreshPending = false;
  private readonly providerInstancesCache = new Map<
    string,
    {
      epoch: number;
      fetchedAtMs: number;
      response: ProviderListInstancesResponse;
    }
  >();
  private readonly providerInstancesInFlight = new Map<
    string,
    {
      epoch: number;
      promise: Promise<ProviderListInstancesResponse>;
    }
  >();
  private readonly localMutationDepthByReason: Record<LocalMutationNotificationReason, number> = {
    config: 0,
    auth: 0,
  };
  private readonly bufferedProviderChangedByReason: Record<
    LocalMutationNotificationReason,
    BufferedProviderChangedNotification[]
  > = {
    config: [],
    auth: [],
  };
  private readonly activeModelsRefreshTrackers = new Map<string, Set<ModelsRefreshTracker>>();
  private subscribedClient: ServerRpcClient | undefined;
  private unsubscribeClientNotifications: (() => void) | undefined;
  private readonly stopClientConnectedListener: () => void;
  private disposed = false;

  constructor(private readonly ctx: WorkbenchServiceContext) {
    this.stopClientConnectedListener = onSharedDesktopServerClientConnected((client) => {
      this.attachDaemonNotificationClient(client);
    });
  }

  providerRevision(): number {
    return this.providerRevisionValue;
  }

  isModelReadyForSnapshot(ref: ModelRef): boolean {
    if (isEmptyModelRef(ref)) return false;
    const cached = this.providerInstancesCache.get(i18n.language || "");
    if (cached) return isProviderModelReady(cached.response.instances, ref);
    // A projection can precede the first provider inspection or follow an invalidation.
    // Keep the gate closed until all viewers can receive the inspected state.
    if (!this.disposed && !this.readinessRefreshPending) {
      this.readinessRefreshPending = true;
      void this.providerListInstances()
        .then(() => {
          if (!this.disposed) this.ctx.runtime.requestThrottledLiveSnapshotEmit();
        })
        .catch(() => {})
        .finally(() => {
          this.readinessRefreshPending = false;
        });
    }
    return false;
  }

  shutdown(): void {
    this.disposed = true;
    this.invalidateProviderInstancesCache();
    this.bufferedProviderChangedByReason.config.length = 0;
    this.bufferedProviderChangedByReason.auth.length = 0;
    this.activeModelsRefreshTrackers.clear();
    this.stopClientConnectedListener();
    this.unsubscribeClientNotifications?.();
    this.unsubscribeClientNotifications = undefined;
    this.subscribedClient = undefined;
  }

  private attachDaemonNotificationClient(client: ServerRpcClient): void {
    if (this.disposed || this.subscribedClient === client) {
      return;
    }
    this.invalidateProviderInstancesCache();
    this.unsubscribeClientNotifications?.();
    this.subscribedClient = client;
    this.unsubscribeClientNotifications = client.onNotification((notification) => {
      if (notification.method !== PROVIDER_CHANGED_NOTIFICATION) {
        return;
      }
      this.handleProviderChangedNotification(notification.params);
    });
  }

  private scheduleProviderChangedSync(instanceId: string | undefined): void {
    void this.syncAfterProviderMutation(
      instanceId !== undefined ? { instanceId } : undefined,
    ).catch((error) => {
      console.warn("[desktop-host] provider.changed sync failed", error);
    });
  }

  private consumeBufferedProviderChangedNotification(
    reason: LocalMutationNotificationReason,
    instanceId: string | undefined,
  ): void {
    const normalizedInstanceId = instanceId?.trim();
    if (!normalizedInstanceId) {
      return;
    }
    const queue = this.bufferedProviderChangedByReason[reason];
    const index = queue.findIndex((entry) => entry.instanceId === normalizedInstanceId);
    if (index >= 0) {
      queue.splice(index, 1);
    }
  }

  private flushBufferedProviderChangedNotifications(reason: LocalMutationNotificationReason): void {
    if (this.disposed || !this.ctx.state() || this.localMutationDepthByReason[reason] > 0) {
      return;
    }
    const pending = this.bufferedProviderChangedByReason[reason].splice(0);
    for (const notification of pending) {
      this.scheduleProviderChangedSync(notification.instanceId);
    }
  }

  private handleProviderChangedNotification(params: unknown): void {
    if (this.disposed) {
      return;
    }
    const parsed = parseProviderChangedNotification(params);
    if (!parsed) {
      return;
    }
    // Always invalidate cached instances eagerly, even before host state initializes or runSerialized acquires.
    this.invalidateProviderInstancesCache();
    if (!this.ctx.state()) {
      return;
    }
    if (parsed.reason === "catalog") {
      const syncPromise = this.handleCatalogChangedNotification(parsed.instanceId).catch(
        (error) => {
          console.warn("[desktop-host] provider.changed catalog sync failed", error);
        },
      );
      if (parsed.instanceId !== undefined) {
        const trackers = this.activeModelsRefreshTrackers.get(parsed.instanceId);
        if (trackers) {
          for (const tracker of trackers) {
            tracker.catalogSyncPromise = syncPromise;
          }
        }
      }
      void syncPromise;
      return;
    }
    if (this.localMutationDepthByReason[parsed.reason] > 0) {
      this.bufferedProviderChangedByReason[parsed.reason].push({
        reason: parsed.reason,
        ...(parsed.instanceId !== undefined ? { instanceId: parsed.instanceId } : {}),
      });
      return;
    }
    this.scheduleProviderChangedSync(parsed.instanceId);
  }

  private async handleCatalogChangedNotification(instanceId?: string): Promise<void> {
    if (this.disposed || !this.ctx.state()) {
      return;
    }
    await this.ctx.runSerialized(async () => {
      const state = this.ctx.state();
      if (this.disposed || !state) {
        return;
      }
      this.invalidateModelContextLengths();
      const activeBundle = this.ctx.activeBundle();
      const effectiveActiveModel = resolveEffectivePaneActiveModel(activeBundle, state);
      const listed = effectiveActiveModel.providerId
        ? await this.providerListInstances().catch(() => ({ instances: [] }))
        : { instances: [] };
      this.ctx.setActiveApiKeyConfigured(
        isProviderModelReady(listed.instances, effectiveActiveModel),
      );
      this.providerRevisionValue += 1;
      this.ctx.runtime.emitLiveSnapshotUpdate();
      if (instanceId !== undefined) {
        const trackers = this.activeModelsRefreshTrackers.get(instanceId);
        if (trackers) {
          for (const tracker of trackers) {
            tracker.catalogApplied = true;
          }
        }
      }
    }, "provider.catalog-changed");
  }

  private async runLocalProviderMutation<T>(
    reason: LocalMutationNotificationReason,
    work: (markSynced: (instanceId: string | undefined) => void) => Promise<T>,
  ): Promise<T> {
    this.localMutationDepthByReason[reason] += 1;
    let syncedInstanceId: string | undefined;
    try {
      const result = await work((instanceId) => {
        syncedInstanceId = instanceId;
      });
      if (syncedInstanceId !== undefined) {
        this.consumeBufferedProviderChangedNotification(reason, syncedInstanceId);
      }
      return result;
    } finally {
      this.localMutationDepthByReason[reason] -= 1;
      if (this.localMutationDepthByReason[reason] === 0) {
        this.flushBufferedProviderChangedNotifications(reason);
      }
    }
  }

  async callDaemonProviderRpc<Result = unknown>(method: string, params?: unknown): Promise<Result> {
    const client = await sharedDesktopServerClient(spiritDataDir());
    this.attachDaemonNotificationClient(client);
    return client.call<Result>(method, params ?? {});
  }

  modelCommandContext(): HostModelCommandContext {
    return {
      runSerialized: <T>(work: () => Promise<T>, label?: string) =>
        this.ctx.runSerialized(work, label),
      ensureInitialized: (options) => this.ctx.ensureInitialized(undefined, options),
      requireState: () => this.ctx.requireState(),
      activeBundle: () => this.ctx.activeBundle(),
      isRuntimeBusy: () => this.ctx.isActiveRuntimeBusy(),
      refreshRuntime: (options) => this.ctx.runtime.refreshRuntime(options),
      refreshActiveModelTransportConfig: () => this.ctx.runtime.refreshActiveModelTransportConfig(),
      flushDeferredRuntimeRefreshIfIdle: () => this.ctx.runtime.flushDeferredRuntimeRefreshIfIdle(),
      persistCurrentSessionIfNeeded: () => this.ctx.runtime.persistCurrentSessionIfNeeded(),
      clearActiveContextUsage: () => this.clearActiveBundleContextUsage(),
      setLastRuntimeError: (error) => {
        this.ctx.setLastRuntimeError(error);
      },
      buildSnapshot: () => this.ctx.runtime.buildSnapshot(),
      disposeAllLspServices: () => this.ctx.runtime.disposeAllLspServices(),
      invalidateToolExecutors: () => this.ctx.runtime.invalidateToolExecutors(),
      applyWebToolExposureToRuntimes: (exposure) =>
        this.ctx.runtime.applyWebToolExposureToRuntimes(exposure),
      refreshLspSnapshot: () => this.ctx.runtime.refreshLspSnapshot(),
      resolveInspectedModel: async (ref): Promise<ProviderInspectedModelDto | undefined> => {
        const listed = await this.providerListInstances();
        const instance = listed.instances.find(
          (entry) => entry.id === ref.providerId && entry.enabled && entry.status === "ready",
        );
        return instance?.models.find((model) => model.name === ref.name);
      },
      updateProviderModelPreferences: async (instanceId, modelName, patch) => {
        const response = await this.runLocalProviderMutation("config", async (markSynced) => {
          const result = await this.callDaemonProviderRpc<ProviderModelsUpdatePreferencesResponse>(
            "provider.models.updatePreferences",
            {
              instanceId,
              modelName,
              patch,
            },
          );
          this.invalidateProviderInstancesCache();
          this.providerRevisionValue += 1;
          markSynced(instanceId);
          return result;
        });
        return response.preferences;
      },
    };
  }

  async updateConfig(request: UpdateConfigRequest): Promise<DesktopSnapshot> {
    return updateConfigCommand(this.modelCommandContext(), request);
  }

  async syncLocale(request: SyncLocaleRequest): Promise<DesktopSnapshot> {
    const nextLocale = request?.locale?.trim();
    return this.ctx.runSerialized(async () => {
      if (nextLocale && i18n.language !== nextLocale) {
        await i18n.changeLanguage(nextLocale);
        this.invalidateProviderInstancesCache();
      }
      if (!this.ctx.state()) {
        await this.ctx.ensureInitialized();
      } else {
        await this.ctx.extensions.relocalizeExtensionsForLocale();
      }
      this.ctx.runtime.emitLiveSnapshotUpdate();
      return this.ctx.runtime.buildSnapshot();
    }, "sync-locale");
  }

  resolveCachedContextLength(ref: ModelRef): number | undefined {
    return this.modelContextLengthsByRef.get(modelRefKey(ref));
  }

  hasAttemptedContextUsageCatalog(ref: ModelRef): boolean {
    return this.contextUsageCatalogAttempted.has(modelRefKey(ref));
  }

  clearActiveBundleContextUsage(): void {
    const bundle = this.ctx.sessionRegistry.getActive();
    if (!bundle) {
      return;
    }
    bundle.contextUsage = undefined;
  }

  private cacheModelContextLengths(
    instanceId: string,
    models: readonly ProviderInspectedModelDto[],
  ): void {
    for (const model of models) {
      const key = modelRefKey({ providerId: instanceId, name: model.name });
      const length = model.profile?.contextLength;
      if (length === undefined) this.modelContextLengthsByRef.delete(key);
      else this.modelContextLengthsByRef.set(key, length);
    }
  }

  private cacheContextLengthsFromRefresh(response: ProviderModelsRefreshResponse): void {
    this.invalidateProviderInstancesCache();
    const instanceKeyPrefix = modelRefKey({ providerId: response.instanceId, name: "" });
    for (const key of this.modelContextLengthsByRef.keys()) {
      if (key.startsWith(instanceKeyPrefix)) {
        this.modelContextLengthsByRef.delete(key);
      }
    }
    for (const key of this.contextUsageCatalogAttempted) {
      if (key.startsWith(instanceKeyPrefix)) {
        this.contextUsageCatalogAttempted.delete(key);
      }
    }
    this.cacheModelContextLengths(response.instanceId, response.models);
  }

  invalidateProviderInstancesCache(): void {
    this.providerInstancesCacheEpoch += 1;
    this.providerInstancesCache.clear();
    this.providerInstancesInFlight.clear();
  }

  private invalidateModelContextLengths(): void {
    this.modelContextLengthsByRef.clear();
    this.contextUsageCatalogAttempted.clear();
    this.invalidateProviderInstancesCache();
  }

  private responseWithActiveModel(
    response: ProviderListInstancesResponse,
  ): ProviderListInstancesResponse {
    const config = this.ctx.state()?.config;
    if (!config) {
      return response;
    }
    return {
      instances: response.instances,
      ...(!isEmptyModelRef(config.activeModel) ? { activeModel: config.activeModel } : {}),
    };
  }

  private async syncAfterProviderMutation(options?: {
    instanceId?: string;
    selectActiveModel?: boolean;
    preferenceModel?: ModelRef;
  }): Promise<void> {
    this.invalidateProviderInstancesCache();
    if (!this.ctx.state()) {
      return;
    }
    await this.ctx.runSerialized(async () => {
      const state = this.ctx.state();
      if (!state) {
        return;
      }
      const prevActiveModel = state.config.activeModel;
      const nextConfig = await loadConfig();
      const activeBundle = this.ctx.activeBundle();
      if (!options?.selectActiveModel) {
        // The persisted default can belong to another viewer. Only clear this pane
        // when its own model was removed, never route its history to that default.
        const selected = activeBundle.runtime?.threadModel;
        const previous = findProviderEntry(state.config.providers, prevActiveModel.providerId);
        const current = findProviderEntry(nextConfig.providers, prevActiveModel.providerId);
        const removed =
          previous &&
          (!current ||
            (previous.manualModels?.some((model) => model.name === prevActiveModel.name) &&
              !current.manualModels?.some((model) => model.name === prevActiveModel.name)));
        if (selected && !activeBundle.deferredRuntimeRefreshWhileBusy?.refreshDaemonConfig) {
          nextConfig.activeModel = { providerId: selected.providerId, name: selected.name };
        } else if (!removed || !isEmptyModelRef(nextConfig.activeModel)) {
          nextConfig.activeModel = prevActiveModel;
        }
      }
      state.config = nextConfig;
      this.invalidateModelContextLengths();
      const activeModelChanged = !modelRefsEqual(prevActiveModel, nextConfig.activeModel);
      if (activeModelChanged) {
        this.clearActiveBundleContextUsage();
        activeBundle.activeModel = nextConfig.activeModel;
      }
      if (options?.preferenceModel) {
        // Only a preference edit for this exact model supersedes thread-specific options.
        // Remote views can have a stored selection before their first runtime attach.
        for (const bundle of this.ctx.sessionRegistry.all()) {
          const model =
            bundle.runtime?.threadModel ??
            bundle.activeModel ??
            (bundle === activeBundle ? nextConfig.activeModel : undefined);
          if (modelRefsEqual(model, options.preferenceModel)) {
            await this.ctx.runtime.refreshRuntimeForBundle(bundle, {
              preferenceModel: options.preferenceModel,
            });
          }
        }
        this.providerRevisionValue += 1;
        this.ctx.runtime.emitLiveSnapshotUpdate();
        return;
      }
      const mutatedInstanceId = options?.instanceId?.trim();
      if (mutatedInstanceId && typeof this.ctx.sessionRegistry.all === "function") {
        for (const bundle of this.ctx.sessionRegistry.all()) {
          if (bundle.id === activeBundle.id || !bundle.runtime) {
            continue;
          }
          const bundleProviderId =
            bundle.activeModel?.providerId ??
            resolveEffectivePaneActiveModel(bundle, state).providerId;
          if (bundleProviderId !== mutatedInstanceId) {
            continue;
          }
          if (bundle.runtime.isBusy()) {
            deferRuntimeRefreshWhileBusy(bundle, {
              kind: "full",
              refreshDaemonConfig: true,
            });
          } else {
            await this.ctx.runtime.refreshRuntimeForBundle(bundle, { refreshDaemonConfig: true });
            this.ctx.runtime.scheduleSessionStartForBundle(bundle, "resume");
          }
        }
      }
      if (this.ctx.isActiveRuntimeBusy()) {
        deferRuntimeRefreshWhileBusy(activeBundle, {
          kind: "full",
          refreshDaemonConfig: true,
        });
        const effectiveActiveModel = resolveEffectivePaneActiveModel(activeBundle, state);
        const listed = effectiveActiveModel.providerId
          ? await this.providerListInstances().catch(() => ({ instances: [] }))
          : { instances: [] };
        this.ctx.setActiveApiKeyConfigured(
          isProviderModelReady(listed.instances, effectiveActiveModel),
        );
      } else {
        await this.ctx.runtime.refreshRuntime({ refreshDaemonConfig: true });
      }
      this.providerRevisionValue += 1;
      this.ctx.runtime.emitLiveSnapshotUpdate();
    }, "provider.sync");
  }

  async providerListCatalog(
    request?: ProviderListCatalogRequest,
  ): Promise<ProviderListCatalogResponse> {
    return this.callDaemonProviderRpc("provider.listCatalog", request ?? {});
  }

  async providerListInstances(
    request?: ProviderListInstancesRequest,
  ): Promise<ProviderListInstancesResponse> {
    const localeKey = request?.locale?.trim() || i18n.language || "";
    const epoch = this.providerInstancesCacheEpoch;
    const now = Date.now();
    const cached = this.providerInstancesCache.get(localeKey);
    if (
      cached &&
      cached.epoch === epoch &&
      now - cached.fetchedAtMs < PROVIDER_LIST_INSTANCES_CACHE_TTL_MS
    ) {
      return this.responseWithActiveModel(cached.response);
    }
    const inFlight = this.providerInstancesInFlight.get(localeKey);
    if (inFlight && inFlight.epoch === epoch) {
      return this.responseWithActiveModel(await inFlight.promise);
    }
    const rpcRequest: ProviderListInstancesRequest = localeKey
      ? { ...request, locale: localeKey }
      : (request ?? {});
    const requestPromise = this.callDaemonProviderRpc<ProviderListInstancesResponse>(
      "provider.listInstances",
      rpcRequest,
    )
      .then((response) => {
        if (this.providerInstancesCacheEpoch === epoch && !this.disposed) {
          for (const instance of response.instances) {
            this.cacheModelContextLengths(instance.id, instance.models);
          }
          this.providerInstancesCache.set(localeKey, {
            epoch,
            fetchedAtMs: Date.now(),
            response,
          });
        }
        return response;
      })
      .finally(() => {
        if (this.providerInstancesInFlight.get(localeKey)?.promise === requestPromise) {
          this.providerInstancesInFlight.delete(localeKey);
        }
      });
    this.providerInstancesInFlight.set(localeKey, { epoch, promise: requestPromise });
    return requestPromise;
  }

  async providerConnect(request: ProviderConnectRequest): Promise<ProviderConnectResponse> {
    return this.runLocalProviderMutation("config", async (markSynced) => {
      const response = await this.callDaemonProviderRpc<ProviderConnectResponse>(
        "provider.connect",
        request,
      );
      this.invalidateProviderInstancesCache();
      await this.syncAfterProviderMutation({
        instanceId: response.instance.id,
        selectActiveModel: !!request.setActiveModel,
      });
      markSynced(response.instance.id);
      return response;
    });
  }

  async providerDisconnect(
    request: ProviderDisconnectRequest,
  ): Promise<ProviderDisconnectResponse> {
    return this.runLocalProviderMutation("config", async (markSynced) => {
      const response = await this.callDaemonProviderRpc<ProviderDisconnectResponse>(
        "provider.disconnect",
        request,
      );
      this.invalidateProviderInstancesCache();
      await this.syncAfterProviderMutation({ instanceId: request.instanceId });
      markSynced(request.instanceId);
      return response;
    });
  }

  async providerModelsList(
    request: ProviderModelsListRequest,
  ): Promise<ProviderModelsListResponse> {
    const response = await this.callDaemonProviderRpc<ProviderModelsListResponse>(
      "provider.models.list",
      request,
    );
    this.cacheModelContextLengths(response.instanceId, response.models);
    return response;
  }

  async providerModelsRefresh(
    request: ProviderModelsRefreshRequest,
  ): Promise<ProviderModelsRefreshResponse> {
    const tracker: ModelsRefreshTracker = { catalogApplied: false };
    let trackers = this.activeModelsRefreshTrackers.get(request.instanceId);
    if (!trackers) {
      trackers = new Set();
      this.activeModelsRefreshTrackers.set(request.instanceId, trackers);
    }
    trackers.add(tracker);
    try {
      const response = await this.callDaemonProviderRpc<ProviderModelsRefreshResponse>(
        "provider.models.refresh",
        request,
      );
      this.invalidateProviderInstancesCache();
      if (tracker.catalogSyncPromise) {
        await tracker.catalogSyncPromise;
      }
      await this.ctx.runSerialized(async () => {
        this.cacheContextLengthsFromRefresh(response);
        if (tracker.catalogApplied) {
          return;
        }
        const state = this.ctx.state();
        if (state) {
          const activeBundle = this.ctx.activeBundle();
          const effectiveActiveModel = resolveEffectivePaneActiveModel(activeBundle, state);
          if (effectiveActiveModel.providerId === request.instanceId) {
            const listed = await this.providerListInstances().catch(() => ({ instances: [] }));
            this.ctx.setActiveApiKeyConfigured(
              isProviderModelReady(listed.instances, effectiveActiveModel),
            );
          }
        }
        this.providerRevisionValue += 1;
        this.ctx.runtime.emitLiveSnapshotUpdate();
      }, "provider.models-refresh");
      return response;
    } finally {
      trackers.delete(tracker);
      if (trackers.size === 0) {
        this.activeModelsRefreshTrackers.delete(request.instanceId);
      }
    }
  }

  async providerManualModelsAdd(
    request: ProviderManualModelsAddRequest,
  ): Promise<ProviderManualModelsAddResponse> {
    return this.runLocalProviderMutation("config", async (markSynced) => {
      const response = await this.callDaemonProviderRpc<ProviderManualModelsAddResponse>(
        "provider.manualModels.add",
        request,
      );
      this.invalidateProviderInstancesCache();
      await this.syncAfterProviderMutation({
        instanceId: request.instanceId,
        selectActiveModel: !!request.setActiveModel,
      });
      markSynced(request.instanceId);
      return response;
    });
  }

  async providerManualModelsReplace({
    instanceId,
    expectedModels,
    models,
  }: ProviderManualModelsReplaceRequest): Promise<ProviderManualModelsReplaceResponse> {
    return this.runLocalProviderMutation("config", async (markSynced) => {
      const response = await this.callDaemonProviderRpc<ProviderManualModelsReplaceResponse>(
        "provider.updateInstance",
        { instanceId, manualModels: models, expectedManualModels: expectedModels },
      );
      this.invalidateProviderInstancesCache();
      await this.syncAfterProviderMutation({ instanceId });
      markSynced(instanceId);
      return response;
    });
  }

  async providerManualModelsRemove(
    request: ProviderManualModelsRemoveRequest,
  ): Promise<ProviderManualModelsRemoveResponse> {
    return this.runLocalProviderMutation("config", async (markSynced) => {
      const response = await this.callDaemonProviderRpc<ProviderManualModelsRemoveResponse>(
        "provider.manualModels.remove",
        request,
      );
      this.invalidateProviderInstancesCache();
      await this.syncAfterProviderMutation({ instanceId: request.instanceId });
      markSynced(request.instanceId);
      return response;
    });
  }

  async providerModelsUpdatePreferences(
    request: ProviderModelsUpdatePreferencesRequest,
  ): Promise<ProviderModelsUpdatePreferencesResponse> {
    return this.runLocalProviderMutation("config", async (markSynced) => {
      const response = await this.callDaemonProviderRpc<ProviderModelsUpdatePreferencesResponse>(
        "provider.models.updatePreferences",
        request,
      );
      this.invalidateProviderInstancesCache();
      await this.syncAfterProviderMutation({
        preferenceModel: { providerId: request.instanceId.trim(), name: request.modelName.trim() },
      });
      markSynced(request.instanceId);
      return response;
    });
  }

  async providerAuthBegin(request: ProviderAuthBeginRequest): Promise<ProviderAuthBeginResponse> {
    return this.runLocalProviderMutation("auth", async (markSynced) => {
      const response = await this.callDaemonProviderRpc<ProviderAuthBeginResponse>(
        "provider.auth.begin",
        request,
      );
      if (response.status === "completed" || response.step?.type === "completed") {
        this.invalidateProviderInstancesCache();
        await this.syncAfterProviderMutation({ instanceId: response.instanceId });
        markSynced(response.instanceId);
      }
      return response;
    });
  }

  async providerAuthPoll(request: ProviderAuthPollRequest): Promise<ProviderAuthPollResponse> {
    return this.runLocalProviderMutation("auth", async (markSynced) => {
      const response = await this.callDaemonProviderRpc<ProviderAuthPollResponse>(
        "provider.auth.poll",
        request,
      );
      if (response.status === "completed" || response.step?.type === "completed") {
        this.invalidateProviderInstancesCache();
        await this.syncAfterProviderMutation({ instanceId: response.instanceId });
        markSynced(response.instanceId);
      }
      return response;
    });
  }

  async providerAuthCancel(
    request: ProviderAuthCancelRequest,
  ): Promise<ProviderAuthCancelResponse> {
    return this.callDaemonProviderRpc("provider.auth.cancel", request);
  }

  async refreshContextUsageCatalogForBundle(
    bundle: SessionBundle,
    usage: { inputTokens: number },
    activeModel: ContextUsageModelProfile,
  ): Promise<void> {
    if (!activeModel.providerId) {
      return;
    }
    this.pendingContextUsageCatalogRefresh = { bundle, usage, activeModel };
    await this.runCoalescedContextUsageCatalogRefresh();
  }

  private async runCoalescedContextUsageCatalogRefresh(): Promise<void> {
    if (this.contextUsageCatalogRefreshInFlight) {
      return this.contextUsageCatalogRefreshInFlight;
    }

    this.contextUsageCatalogRefreshInFlight = (async () => {
      try {
        while (this.pendingContextUsageCatalogRefresh) {
          const pending = this.pendingContextUsageCatalogRefresh;
          this.pendingContextUsageCatalogRefresh = undefined;
          await this.ctx.runSerialized(async () => {
            await this.applyContextUsageCatalogRefresh(pending);
          });
        }
      } finally {
        this.contextUsageCatalogRefreshInFlight = null;
      }
    })();

    return this.contextUsageCatalogRefreshInFlight;
  }

  async applyContextUsageCatalogRefresh(input: {
    bundle: SessionBundle;
    usage: { inputTokens: number };
    activeModel: ContextUsageModelProfile;
  }): Promise<void> {
    const { bundle, usage, activeModel } = input;
    const state = this.ctx.state();
    if (!state || !activeModel.providerId) {
      return;
    }
    const provider = findProviderEntry(state.config.providers, activeModel.providerId);
    if (!provider) {
      return;
    }
    const cacheKey = modelRefKey({ providerId: provider.id, name: activeModel.name });
    let contextLength = this.modelContextLengthsByRef.get(cacheKey);
    if (contextLength === undefined && !this.contextUsageCatalogAttempted.has(cacheKey)) {
      this.contextUsageCatalogAttempted.add(cacheKey);
      const listed = await this.providerModelsList({
        instanceId: provider.id,
      }).catch(() => undefined);
      contextLength =
        this.modelContextLengthsByRef.get(cacheKey) ??
        listed?.models.find((entry) => entry.name === activeModel.name)?.profile?.contextLength;
    }
    if (contextLength === undefined) {
      return;
    }
    bundle.contextUsage = {
      inputTokens: usage.inputTokens,
      contextLength,
      percent: buildContextUsagePercent(usage.inputTokens, contextLength),
    };
    this.ctx.runtime.requestThrottledLiveSnapshotEmit();
  }
}
