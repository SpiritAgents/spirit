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
  ProviderInspectedInstanceDto,
  ProviderInspectedModelDto,
  ProviderListCatalogRequest,
  ProviderListCatalogResponse,
  ProviderListInstancesRequest,
  ProviderListInstancesResponse,
  ProviderManualModelsAddRequest,
  ProviderManualModelsAddResponse,
  ProviderManualModelsRemoveRequest,
  ProviderManualModelsRemoveResponse,
  ProviderModelsListRequest,
  ProviderModelsListResponse,
  ProviderModelsRefreshRequest,
  ProviderModelsRefreshResponse,
  ProviderModelsUpdatePreferencesRequest,
  ProviderModelsUpdatePreferencesResponse,
  ProviderWorktreeGenerateNamesRequest,
  ProviderWorktreeGenerateNamesResponse,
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
  private readonly providerModelProfilesByRef = new Map<
    string,
    { contextLength?: number; capabilities?: readonly string[] }
  >();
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
      this.invalidateProviderProfileCache();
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
      refreshRuntime: () => this.ctx.runtime.refreshRuntime(),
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

  resolveModelCapabilities(ref: ModelRef): readonly string[] | undefined {
    return this.providerModelProfilesByRef.get(modelRefKey(ref))?.capabilities;
  }

  resolveCachedContextLength(ref: ModelRef): number | undefined {
    return this.providerModelProfilesByRef.get(modelRefKey(ref))?.contextLength;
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

  private cacheProfilesFromInstances(instances: readonly ProviderInspectedInstanceDto[]): void {
    for (const instance of instances) {
      for (const model of instance.models) {
        if (!model.profile) {
          continue;
        }
        const key = modelRefKey({ providerId: instance.id, name: model.name });
        this.providerModelProfilesByRef.set(key, {
          ...(model.profile.contextLength !== undefined
            ? { contextLength: model.profile.contextLength }
            : {}),
          ...(model.profile.capabilities !== undefined
            ? { capabilities: [...model.profile.capabilities] }
            : {}),
        });
      }
    }
  }

  private cacheProfilesFromModelsList(response: ProviderModelsListResponse): void {
    for (const model of response.models) {
      if (!model.profile) {
        continue;
      }
      const key = modelRefKey({ providerId: response.instanceId, name: model.name });
      this.providerModelProfilesByRef.set(key, {
        ...(model.profile.contextLength !== undefined
          ? { contextLength: model.profile.contextLength }
          : {}),
        ...(model.profile.capabilities !== undefined
          ? { capabilities: [...model.profile.capabilities] }
          : {}),
      });
    }
  }

  private cacheProfilesFromModelsRefresh(response: ProviderModelsRefreshResponse): void {
    this.invalidateProviderInstancesCache();
    const instanceKeyPrefix = modelRefKey({ providerId: response.instanceId, name: "" });
    for (const key of this.providerModelProfilesByRef.keys()) {
      if (key.startsWith(instanceKeyPrefix)) {
        this.providerModelProfilesByRef.delete(key);
      }
    }
    for (const key of this.contextUsageCatalogAttempted) {
      if (key.startsWith(instanceKeyPrefix)) {
        this.contextUsageCatalogAttempted.delete(key);
      }
    }
    for (const model of response.models) {
      if (!model.profile) {
        continue;
      }
      const key = modelRefKey({ providerId: response.instanceId, name: model.name });
      this.providerModelProfilesByRef.set(key, {
        ...(model.profile.contextLength !== undefined
          ? { contextLength: model.profile.contextLength }
          : {}),
        ...(model.profile.capabilities !== undefined
          ? { capabilities: [...model.profile.capabilities] }
          : {}),
      });
    }
  }

  invalidateProviderInstancesCache(): void {
    this.providerInstancesCacheEpoch += 1;
    this.providerInstancesCache.clear();
    this.providerInstancesInFlight.clear();
  }

  private invalidateProviderProfileCache(): void {
    this.providerModelProfilesByRef.clear();
    this.contextUsageCatalogAttempted.clear();
    this.invalidateProviderInstancesCache();
  }

  private responseWithCurrentRoleRefs(
    response: ProviderListInstancesResponse,
  ): ProviderListInstancesResponse {
    const config = this.ctx.state()?.config;
    if (!config) {
      return response;
    }
    return {
      instances: response.instances,
      ...(config.activeModel && !isEmptyModelRef(config.activeModel)
        ? { activeModel: config.activeModel }
        : {}),
      ...(config.secondaryLanguageModel && !isEmptyModelRef(config.secondaryLanguageModel)
        ? { secondaryLanguageModel: config.secondaryLanguageModel }
        : {}),
      ...(config.imageGenerationModel && !isEmptyModelRef(config.imageGenerationModel)
        ? { imageGenerationModel: config.imageGenerationModel }
        : {}),
      ...(config.videoGenerationModel && !isEmptyModelRef(config.videoGenerationModel)
        ? { videoGenerationModel: config.videoGenerationModel }
        : {}),
    };
  }

  private async syncAfterProviderMutation(options?: {
    instanceId?: string;
    inferencePreferenceOnly?: boolean;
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
      state.config = nextConfig;
      this.invalidateProviderProfileCache();
      const activeBundle = this.ctx.activeBundle();
      const activeModelChanged = !modelRefsEqual(prevActiveModel, nextConfig.activeModel);
      if (activeModelChanged) {
        this.clearActiveBundleContextUsage();
        activeBundle.activeModel = nextConfig.activeModel;
      }
      const inferencePreferenceOnly =
        options?.inferencePreferenceOnly === true && !activeModelChanged;
      const mutatedInstanceId = options?.instanceId?.trim();
      if (mutatedInstanceId && typeof this.ctx.sessionRegistry.all === "function") {
        for (const bundle of this.ctx.sessionRegistry.all()) {
          if (bundle.id === activeBundle.id || !bundle.runtime?.isBusy()) {
            continue;
          }
          const bundleProviderId =
            bundle.activeModel?.providerId ??
            resolveEffectivePaneActiveModel(bundle, state).providerId;
          if (bundleProviderId === mutatedInstanceId) {
            deferRuntimeRefreshWhileBusy(bundle, {
              kind: inferencePreferenceOnly ? "inference-preference" : "full",
              refreshDaemonConfig: true,
            });
          }
        }
      }
      if (inferencePreferenceOnly) {
        await this.ctx.runtime.refreshActiveModelTransportConfig();
      } else if (this.ctx.isActiveRuntimeBusy()) {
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
      return this.responseWithCurrentRoleRefs(cached.response);
    }
    const inFlight = this.providerInstancesInFlight.get(localeKey);
    if (inFlight && inFlight.epoch === epoch) {
      return this.responseWithCurrentRoleRefs(await inFlight.promise);
    }
    const rpcRequest: ProviderListInstancesRequest = localeKey
      ? { ...request, locale: localeKey }
      : (request ?? {});
    const requestPromise = this.callDaemonProviderRpc<ProviderListInstancesResponse>(
      "provider.listInstances",
      rpcRequest,
    )
      .then((response) => {
        this.cacheProfilesFromInstances(response.instances);
        if (this.providerInstancesCacheEpoch === epoch && !this.disposed) {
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
      await this.syncAfterProviderMutation({ instanceId: response.instance.id });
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
    this.cacheProfilesFromModelsList(response);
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
        this.cacheProfilesFromModelsRefresh(response);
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
      await this.syncAfterProviderMutation({ instanceId: request.instanceId });
      markSynced(request.instanceId);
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
        instanceId: request.instanceId,
        inferencePreferenceOnly: true,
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

  async providerWorktreeGenerateNames(
    request: ProviderWorktreeGenerateNamesRequest,
  ): Promise<ProviderWorktreeGenerateNamesResponse> {
    return this.callDaemonProviderRpc("provider.worktree.generateNames", request);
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
    let contextLength = this.providerModelProfilesByRef.get(cacheKey)?.contextLength;
    if (contextLength === undefined && !this.contextUsageCatalogAttempted.has(cacheKey)) {
      this.contextUsageCatalogAttempted.add(cacheKey);
      const listed = await this.providerModelsList({
        instanceId: provider.id,
      }).catch(() => undefined);
      contextLength =
        this.providerModelProfilesByRef.get(cacheKey)?.contextLength ??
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
    if (bundle.id === this.ctx.sessionRegistry.activeSessionId()) {
      this.ctx.runtime.emitLiveSnapshotUpdate();
    }
  }
}
