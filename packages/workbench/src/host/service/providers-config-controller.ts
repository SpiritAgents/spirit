import { CodeCompletionEditJournal } from "@spiritagent/code-completion";
import { isProviderModelReady } from "@spiritagent/api/provider-readiness";
import { findProviderEntry, modelRefKey, modelRefsEqual } from "@spiritagent/config";
import type {
  CodeCompletionResponse,
  DesktopSnapshot,
  ModelRef,
  ProviderAuthBeginRequest,
  ProviderAuthBeginResponse,
  ProviderAuthCancelRequest,
  ProviderAuthCancelResponse,
  ProviderAuthPollRequest,
  ProviderAuthPollResponse,
  ProviderCodeCompletionRpcRequest,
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
  RecordCodeCompletionFileStateRequest,
  RequestCodeCompletionRequest,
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
  private readonly codeCompletionJournalsByWorkspaceRoot = new Map<
    string,
    CodeCompletionEditJournal
  >();
  private readonly activeCodeCompletionRequestIdByWorkspaceRoot = new Map<string, string>();
  private contextUsageCatalogRefreshInFlight: Promise<void> | null = null;
  private pendingContextUsageCatalogRefresh:
    | {
        bundle: SessionBundle;
        usage: { inputTokens: number };
        activeModel: ContextUsageModelProfile;
      }
    | undefined;
  private providerRevisionValue = 0;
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
    if (this.disposed || !this.ctx.state()) {
      return;
    }
    const parsed = parseProviderChangedNotification(params);
    if (!parsed) {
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
      }
      if (!this.ctx.state()) {
        await this.ctx.ensureInitialized();
      } else {
        await this.ctx.extensions.relocalizeExtensionsForLocale();
      }
      const snapshot = this.ctx.runtime.buildSnapshot();
      this.ctx.runtime.emitLiveSnapshotUpdate();
      return snapshot;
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

  private invalidateProviderProfileCache(): void {
    this.providerModelProfilesByRef.clear();
    this.contextUsageCatalogAttempted.clear();
  }

  private async syncAfterProviderMutation(options?: {
    instanceId?: string;
    inferencePreferenceOnly?: boolean;
  }): Promise<void> {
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
    const response = await this.callDaemonProviderRpc<ProviderListInstancesResponse>(
      "provider.listInstances",
      request ?? {},
    );
    this.cacheProfilesFromInstances(response.instances);
    return response;
  }

  async providerConnect(request: ProviderConnectRequest): Promise<ProviderConnectResponse> {
    return this.runLocalProviderMutation("config", async (markSynced) => {
      const response = await this.callDaemonProviderRpc<ProviderConnectResponse>(
        "provider.connect",
        request,
      );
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

  private async providerCodeCompletionRequest(
    request: ProviderCodeCompletionRpcRequest,
  ): Promise<CodeCompletionResponse> {
    return this.callDaemonProviderRpc("provider.codeCompletion.request", request);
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

  private getCodeCompletionJournal(workspaceRoot: string): CodeCompletionEditJournal {
    let journal = this.codeCompletionJournalsByWorkspaceRoot.get(workspaceRoot);
    if (!journal) {
      journal = new CodeCompletionEditJournal();
      this.codeCompletionJournalsByWorkspaceRoot.set(workspaceRoot, journal);
    }
    return journal;
  }

  clearCodeCompletionState(workspaceRoot: string): void {
    this.codeCompletionJournalsByWorkspaceRoot.delete(workspaceRoot);
    const activeRequestId = this.activeCodeCompletionRequestIdByWorkspaceRoot.get(workspaceRoot);
    if (activeRequestId) {
      this.activeCodeCompletionRequestIdByWorkspaceRoot.delete(workspaceRoot);
      void this.callDaemonProviderRpc("provider.codeCompletion.abort", {
        requestId: activeRequestId,
      }).catch(() => undefined);
    }
  }

  async requestCodeCompletion(
    request: RequestCodeCompletionRequest,
  ): Promise<CodeCompletionResponse> {
    const state = this.ctx.requireState();
    if (!state.config.agents.codeCompletion.enabled) {
      return { operations: [] };
    }
    const workspaceRoot = state.workspaceRoot;
    const previousRequestId = this.activeCodeCompletionRequestIdByWorkspaceRoot.get(workspaceRoot);
    if (previousRequestId) {
      void this.callDaemonProviderRpc("provider.codeCompletion.abort", {
        requestId: previousRequestId,
      }).catch(() => undefined);
    }
    const requestId = crypto.randomUUID();
    this.activeCodeCompletionRequestIdByWorkspaceRoot.set(workspaceRoot, requestId);
    const recentEdits = this.codeCompletionJournalsByWorkspaceRoot
      .get(workspaceRoot)
      ?.formatRecentEdits() ?? { text: "", truncated: false };
    try {
      const response = await this.providerCodeCompletionRequest({
        workspaceRoot,
        relativePath: request.relativePath,
        languageId: request.languageId,
        documentText: request.documentText,
        cursorLine: request.cursorLine,
        cursorColumn: request.cursorColumn,
        recentEditsText: recentEdits.text,
        recentEditsTruncated: recentEdits.truncated,
        requestId,
      });
      if (this.activeCodeCompletionRequestIdByWorkspaceRoot.get(workspaceRoot) !== requestId) {
        return { operations: [] };
      }
      return response;
    } catch (error) {
      if (this.activeCodeCompletionRequestIdByWorkspaceRoot.get(workspaceRoot) !== requestId) {
        return { operations: [] };
      }
      throw error;
    } finally {
      if (this.activeCodeCompletionRequestIdByWorkspaceRoot.get(workspaceRoot) === requestId) {
        this.activeCodeCompletionRequestIdByWorkspaceRoot.delete(workspaceRoot);
      }
    }
  }

  async abortCodeCompletion(): Promise<void> {
    const workspaceRoot = this.ctx.requireState().workspaceRoot;
    const activeRequestId = this.activeCodeCompletionRequestIdByWorkspaceRoot.get(workspaceRoot);
    if (!activeRequestId) {
      return;
    }
    this.activeCodeCompletionRequestIdByWorkspaceRoot.delete(workspaceRoot);
    await this.callDaemonProviderRpc("provider.codeCompletion.abort", {
      requestId: activeRequestId,
    }).catch(() => undefined);
  }

  async recordCodeCompletionFileState(
    request: RecordCodeCompletionFileStateRequest,
  ): Promise<void> {
    const state = this.ctx.requireState();
    if (!state.config.agents.codeCompletion.enabled) {
      return;
    }
    this.getCodeCompletionJournal(state.workspaceRoot).recordFileState({
      relativePath: request.relativePath,
      baselineText: request.baselineText,
      currentText: request.currentText,
    });
  }
}
