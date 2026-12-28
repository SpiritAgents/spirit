import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ModelEffortSelection, ModelServiceTier } from "@spiritagent/ui/model-picker";
import type { HostApi } from "@/host-api";
import i18n from "@/lib/i18n";
import {
  buildNeutralPickerModels,
  toProviderEntryMetas,
  toProviderPickerCatalogRows,
} from "@/lib/provider-model-profiles";
import type {
  DesktopSnapshot,
  ModelRef,
  ProviderAuthBeginRequest,
  ProviderAuthCancelRequest,
  ProviderAuthPollRequest,
  ProviderConnectRequest,
  ProviderContributionSummaryDto,
  ProviderDisconnectRequest,
  ProviderInspectedInstanceDto,
  ProviderListCatalogResponse,
  ProviderListInstancesResponse,
  ProviderManualModelsAddRequest,
  ProviderManualModelsReplaceRequest,
  ProviderModelPreferencesPatch,
  ProviderModelsRefreshRequest,
} from "@spiritagent/api/types";
import { describeError, requireApi, type BusyAction } from "./helpers";

export interface ProviderFetchResult {
  catalogResult: ProviderListCatalogResponse | null;
  instancesResult: ProviderListInstancesResponse | null;
}

export async function fetchProviderState(
  api: HostApi,
  locale: string,
): Promise<ProviderFetchResult> {
  const [catalogResult, instancesResult] = await Promise.all([
    api.providerListCatalog({ locale }).catch(() => null),
    api.providerListInstances({ locale }).catch(() => null),
  ]);
  return { catalogResult, instancesResult };
}

function computeExtensionSignature(snapshot: DesktopSnapshot): string {
  return (snapshot.extensionsList ?? [])
    .map((ext) => `${ext.id}:${ext.enabled ? 1 : 0}:${ext.version}`)
    .join("|");
}

function computeProviderRefreshKey(snapshot: DesktopSnapshot): string {
  const extensionSignature = computeExtensionSignature(snapshot);
  if (snapshot.config.providerRevision !== undefined) {
    return `rev:${snapshot.config.providerRevision}:${extensionSignature}`;
  }
  const providers = (snapshot.config.providers ?? [])
    .map(
      (entry) =>
        `${entry.id}:${entry.label ?? ""}:${entry.enabled === false ? 0 : 1}:${JSON.stringify(entry.config ?? {})}`,
    )
    .join("|");
  const models = (snapshot.config.models ?? [])
    .map(
      (model) =>
        `${model.providerId}/${model.name}:${model.effort ?? ""}:${model.reasoningMode ?? ""}:${model.thinkingEnabled ?? ""}:${model.serviceTier ?? ""}`,
    )
    .join("|");
  return `cfg:${extensionSignature}:${providers}#${models}`;
}

export interface UseProviderRuntimeOptions {
  api: HostApi | null;
  snapshot: DesktopSnapshot | null;
  applySnapshot: (next: DesktopSnapshot) => void;
  setBusyAction: (action: BusyAction) => void;
  setRuntimeError: (message: string) => void;
}

export function useProviderRuntime({
  api,
  snapshot,
  applySnapshot,
  setBusyAction,
  setRuntimeError,
}: UseProviderRuntimeOptions) {
  const [providerCatalog, setProviderCatalog] = useState<ProviderContributionSummaryDto[]>([]);
  const [providerInstances, setProviderInstances] = useState<ProviderInspectedInstanceDto[]>([]);
  const [providerInstancesLoaded, setProviderInstancesLoaded] = useState(false);
  const providerFetchSeqRef = useRef(0);
  const providerSyncSeqRef = useRef(0);
  const lastSyncedRefreshKeyRef = useRef<{ api: HostApi; key: string } | null>(null);

  const commitProviderState = useCallback((result: ProviderFetchResult) => {
    if (result.catalogResult?.items) {
      setProviderCatalog(result.catalogResult.items);
    }
    if (result.instancesResult?.instances) {
      setProviderInstances(result.instancesResult.instances);
      setProviderInstancesLoaded(true);
    }
  }, []);

  const commitLocaleProviderState = useCallback(
    (result: ProviderFetchResult) => {
      // Invalidate any in-flight provider fetch started before this locale commit.
      providerFetchSeqRef.current += 1;
      commitProviderState(result);
    },
    [commitProviderState],
  );

  const markProviderSnapshotSynced = useCallback(
    (host: HostApi, syncedSnapshot: DesktopSnapshot) => {
      lastSyncedRefreshKeyRef.current = {
        api: host,
        key: computeProviderRefreshKey(syncedSnapshot),
      };
    },
    [],
  );

  const refreshProvidersInternal = useCallback(
    async (localeOverride?: string, isCancelled?: () => boolean): Promise<boolean> => {
      if (!api) {
        return false;
      }
      const fetchSeq = ++providerFetchSeqRef.current;
      const locale = localeOverride ?? i18n.resolvedLanguage ?? i18n.language;
      const result = await fetchProviderState(api, locale);
      if (isCancelled?.() || fetchSeq !== providerFetchSeqRef.current) {
        return false;
      }
      commitProviderState(result);
      return true;
    },
    [api, commitProviderState],
  );

  const refreshProviders = useCallback(
    async (localeOverride?: string, isCancelled?: () => boolean): Promise<void> => {
      await refreshProvidersInternal(localeOverride, isCancelled);
    },
    [refreshProvidersInternal],
  );

  const syncAfterProviderMutation = useCallback(
    async (host: HostApi) => {
      const syncSeq = ++providerSyncSeqRef.current;
      const committed = await refreshProvidersInternal();
      if (syncSeq !== providerSyncSeqRef.current) {
        return;
      }
      const nextSnap = await host.poll().catch(() => null);
      if (nextSnap && syncSeq === providerSyncSeqRef.current) {
        if (committed) {
          markProviderSnapshotSynced(host, nextSnap);
        }
        applySnapshot(nextSnap);
      }
    },
    [applySnapshot, markProviderSnapshotSynced, refreshProvidersInternal],
  );

  const runProviderMutation = useCallback(
    async <T>(
      busy: BusyAction,
      operation: (host: HostApi) => Promise<T>,
      options: { syncSnapshot?: boolean; reportError?: boolean } = {},
    ): Promise<T> => {
      const host = requireApi(api);
      const reportError = options.reportError ?? true;
      setBusyAction(busy);
      try {
        const res = await operation(host);
        if (options.syncSnapshot) {
          await syncAfterProviderMutation(host);
        } else {
          await refreshProviders();
        }
        if (reportError) {
          setRuntimeError("");
        }
        return res;
      } catch (error) {
        const message = describeError(error);
        if (reportError) {
          setRuntimeError(message);
        }
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, refreshProviders, setBusyAction, setRuntimeError, syncAfterProviderMutation],
  );

  const providerRefreshKey = useMemo(
    () => (snapshot ? computeProviderRefreshKey(snapshot) : null),
    [snapshot],
  );

  useEffect(() => {
    if (!api || providerRefreshKey === null) {
      return;
    }
    const lastSynced = lastSyncedRefreshKeyRef.current;
    if (lastSynced && lastSynced.api === api && lastSynced.key === providerRefreshKey) {
      return;
    }
    let cancelled = false;
    void refreshProvidersInternal(undefined, () => cancelled).then((committed) => {
      if (committed && !cancelled) {
        lastSyncedRefreshKeyRef.current = { api, key: providerRefreshKey };
      }
    });
    return () => {
      cancelled = true;
    };
  }, [api, providerRefreshKey, refreshProvidersInternal]);

  const providerConnect = useCallback(
    (request: ProviderConnectRequest) =>
      runProviderMutation("models", (host) => host.providerConnect(request), {
        syncSnapshot: true,
      }),
    [runProviderMutation],
  );

  const providerDisconnect = useCallback(
    (request: ProviderDisconnectRequest) =>
      runProviderMutation("models", (host) => host.providerDisconnect(request), {
        syncSnapshot: true,
      }),
    [runProviderMutation],
  );

  const providerModelsRefresh = useCallback(
    (request: ProviderModelsRefreshRequest, options?: { reportError?: boolean }) =>
      runProviderMutation("modelsPreview", (host) => host.providerModelsRefresh(request), options),
    [runProviderMutation],
  );

  const providerManualModelsAdd = useCallback(
    (request: ProviderManualModelsAddRequest) =>
      runProviderMutation("models", (host) => host.providerManualModelsAdd(request), {
        syncSnapshot: true,
      }),
    [runProviderMutation],
  );

  const providerManualModelsReplace = useCallback(
    (request: ProviderManualModelsReplaceRequest) =>
      runProviderMutation("models", (host) => host.providerManualModelsReplace(request), {
        syncSnapshot: true,
      }),
    [runProviderMutation],
  );
  const providerAuthBegin = useCallback(
    async (request: ProviderAuthBeginRequest) => requireApi(api).providerAuthBegin(request),
    [api],
  );

  const providerAuthPoll = useCallback(
    async (request: ProviderAuthPollRequest) => requireApi(api).providerAuthPoll(request),
    [api],
  );

  const providerAuthCancel = useCallback(
    async (request: ProviderAuthCancelRequest) =>
      api ? api.providerAuthCancel(request) : { ok: true as const },
    [api],
  );

  // Message rows receive these callbacks, so they must not change with every streamed snapshot.
  const hasSnapshot = snapshot !== null;
  const updateModelKnob = useCallback(
    async (modelRef: ModelRef, patch: ProviderModelPreferencesPatch): Promise<boolean> => {
      if (!api || !hasSnapshot) {
        return false;
      }
      const instanceId = modelRef.providerId.trim();
      const modelName = modelRef.name.trim();
      if (!instanceId || !modelName) {
        return false;
      }

      try {
        await api.providerModelsUpdatePreferences({
          instanceId,
          modelName,
          patch,
        });
        await syncAfterProviderMutation(api);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, hasSnapshot, setRuntimeError, syncAfterProviderMutation],
  );

  const setModelEffort = useCallback(
    (modelRef: ModelRef, effort: ModelEffortSelection): Promise<boolean> =>
      updateModelKnob(modelRef, { effort: effort === "default" ? null : effort }),
    [updateModelKnob],
  );

  const setModelMode = useCallback(
    (modelRef: ModelRef, mode: string | undefined): Promise<boolean> =>
      updateModelKnob(modelRef, { mode: mode?.trim() ? mode : null }),
    [updateModelKnob],
  );

  const setModelThinkingEnabled = useCallback(
    (modelRef: ModelRef, enabled: boolean | undefined): Promise<boolean> =>
      updateModelKnob(modelRef, { thinkingEnabled: enabled === undefined ? null : enabled }),
    [updateModelKnob],
  );

  const setModelServiceTier = useCallback(
    (modelRef: ModelRef, serviceTier: ModelServiceTier | undefined): Promise<boolean> =>
      updateModelKnob(modelRef, { serviceTier: serviceTier?.trim() ? serviceTier : null }),
    [updateModelKnob],
  );

  const pickerModels = useMemo(
    () => buildNeutralPickerModels(providerInstances),
    [providerInstances],
  );
  const pickerProviders = useMemo(
    () => toProviderEntryMetas(providerInstances, providerCatalog),
    [providerCatalog, providerInstances],
  );
  const pickerProviderCatalog = useMemo(
    () => toProviderPickerCatalogRows(providerCatalog),
    [providerCatalog],
  );

  return {
    providerCatalog,
    providerInstances,
    providerInstancesLoaded,
    pickerModels,
    pickerProviders,
    pickerProviderCatalog,
    refreshProviders,
    markProviderSnapshotSynced,
    commitLocaleProviderState,
    providerConnect,
    providerDisconnect,
    providerModelsRefresh,
    providerManualModelsAdd,
    providerManualModelsReplace,
    providerAuthBegin,
    providerAuthPoll,
    providerAuthCancel,
    setModelEffort,
    setModelMode,
    setModelThinkingEnabled,
    setModelServiceTier,
  };
}
