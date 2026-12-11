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
  ProviderModelsAddRequest,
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
  const providerFetchSeqRef = useRef(0);

  const commitProviderState = useCallback((result: ProviderFetchResult) => {
    if (result.catalogResult?.items) {
      setProviderCatalog(result.catalogResult.items);
    }
    if (result.instancesResult?.instances) {
      setProviderInstances(result.instancesResult.instances);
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

  const refreshProviders = useCallback(
    async (localeOverride?: string, isCancelled?: () => boolean) => {
      if (!api) {
        return;
      }
      const fetchSeq = ++providerFetchSeqRef.current;
      const locale = localeOverride ?? i18n.resolvedLanguage ?? i18n.language;
      const result = await fetchProviderState(api, locale);
      if (isCancelled?.() || fetchSeq !== providerFetchSeqRef.current) {
        return;
      }
      commitProviderState(result);
    },
    [api, commitProviderState],
  );

  const syncAfterProviderMutation = useCallback(
    async (host: HostApi) => {
      await refreshProviders();
      const nextSnap = await host.poll().catch(() => null);
      if (nextSnap) {
        applySnapshot(nextSnap);
      }
    },
    [applySnapshot, refreshProviders],
  );

  const runProviderMutation = useCallback(
    async <T>(
      busy: BusyAction,
      operation: (host: HostApi) => Promise<T>,
      options: { syncSnapshot?: boolean } = {},
    ): Promise<T> => {
      const host = requireApi(api);
      setBusyAction(busy);
      try {
        const res = await operation(host);
        if (options.syncSnapshot) {
          await syncAfterProviderMutation(host);
        } else {
          await refreshProviders();
        }
        setRuntimeError("");
        return res;
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, refreshProviders, setBusyAction, setRuntimeError, syncAfterProviderMutation],
  );

  const extensionSignature = useMemo(
    () =>
      (snapshot?.extensionsList ?? [])
        .map((ext) => `${ext.id}:${ext.enabled ? 1 : 0}:${ext.version}`)
        .join("|"),
    [snapshot?.extensionsList],
  );
  const providerConfigSignature = useMemo(() => {
    const providers = (snapshot?.config.providers ?? [])
      .map(
        (entry) =>
          `${entry.id}:${entry.label ?? ""}:${entry.enabled === false ? 0 : 1}:${JSON.stringify(entry.config ?? {})}`,
      )
      .join("|");
    const models = (snapshot?.config.models ?? [])
      .map(
        (model) =>
          `${model.providerId}/${model.name}:${model.effort ?? ""}:${model.reasoningMode ?? ""}:${model.thinkingEnabled ?? ""}:${model.serviceTier ?? ""}`,
      )
      .join("|");
    return `${providers}#${models}`;
  }, [snapshot?.config.models, snapshot?.config.providers]);
  const providerRefreshKey = `${snapshot ? "1" : "0"}:${extensionSignature}:${providerConfigSignature}`;

  useEffect(() => {
    if (!api || !providerRefreshKey) {
      return;
    }
    let cancelled = false;
    void refreshProviders(undefined, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [api, providerRefreshKey, refreshProviders]);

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
    (request: ProviderModelsRefreshRequest) =>
      runProviderMutation("modelsPreview", (host) => host.providerModelsRefresh(request)),
    [runProviderMutation],
  );

  const providerModelsAdd = useCallback(
    (request: ProviderModelsAddRequest) =>
      runProviderMutation("models", (host) => host.providerModelsAdd(request), {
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

  const updateModelKnob = useCallback(
    async (
      modelRef: ModelRef,
      patch: {
        effort?: ModelEffortSelection;
        mode?: string;
        thinkingEnabled?: boolean;
        serviceTier?: ModelServiceTier | null;
      },
    ): Promise<boolean> => {
      if (!api || !snapshot) {
        return false;
      }

      const inspectedInstance = providerInstances.find((inst) => inst.id === modelRef.providerId);
      const inspectedModel = inspectedInstance?.models.find((m) => m.name === modelRef.name);
      if (!inspectedInstance || !inspectedModel) {
        return false;
      }

      try {
        const nextSelection = { ...inspectedModel.selection };
        if ("effort" in patch) {
          if (patch.effort === undefined || patch.effort === "default") {
            delete nextSelection.effort;
          } else {
            nextSelection.effort = patch.effort;
          }
        }
        if ("mode" in patch) {
          if (patch.mode === undefined) {
            delete nextSelection.mode;
          } else {
            nextSelection.mode = patch.mode;
          }
        }
        if ("thinkingEnabled" in patch) {
          if (patch.thinkingEnabled === undefined) {
            delete nextSelection.thinkingEnabled;
          } else {
            nextSelection.thinkingEnabled = patch.thinkingEnabled;
          }
        }
        if ("serviceTier" in patch) {
          if (patch.serviceTier === null || patch.serviceTier === undefined) {
            delete nextSelection.serviceTier;
          } else {
            nextSelection.serviceTier = patch.serviceTier;
          }
        }
        await api.providerModelsUpdate({
          instanceId: inspectedInstance.id,
          model: nextSelection,
        });
        await syncAfterProviderMutation(api);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, providerInstances, setRuntimeError, snapshot, syncAfterProviderMutation],
  );

  const setModelEffort = useCallback(
    (modelRef: ModelRef, effort: ModelEffortSelection): Promise<boolean> =>
      updateModelKnob(modelRef, { effort }),
    [updateModelKnob],
  );

  const setModelMode = useCallback(
    (modelRef: ModelRef, mode: string | undefined): Promise<boolean> =>
      updateModelKnob(modelRef, { mode }),
    [updateModelKnob],
  );

  const setModelThinkingEnabled = useCallback(
    (modelRef: ModelRef, enabled: boolean | undefined): Promise<boolean> =>
      updateModelKnob(modelRef, { thinkingEnabled: enabled }),
    [updateModelKnob],
  );

  const setModelServiceTier = useCallback(
    (modelRef: ModelRef, serviceTier: ModelServiceTier | undefined): Promise<boolean> =>
      updateModelKnob(modelRef, { serviceTier: serviceTier ?? null }),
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
    pickerModels,
    pickerProviders,
    pickerProviderCatalog,
    refreshProviders,
    commitLocaleProviderState,
    providerConnect,
    providerDisconnect,
    providerModelsRefresh,
    providerModelsAdd,
    providerAuthBegin,
    providerAuthPoll,
    providerAuthCancel,
    setModelEffort,
    setModelMode,
    setModelThinkingEnabled,
    setModelServiceTier,
  };
}
