import { useCallback, useEffect, useRef, useState } from "react";

import type {
  ProviderModelsAddRequest,
  ProviderModelsAddResponse,
  ProviderModelsRefreshRequest,
  ProviderModelsRefreshResponse,
} from "@spiritagent/api/types";

import type { ConnectDialogError, ConnectPhase } from "./types";

type UseProviderModelSyncParams = {
  existingInstanceId?: string;
  hasCatalogModels: boolean;
  hasManualModels: boolean;
  open: boolean;
  setPhase: (phase: ConnectPhase) => void;
  setErrorState: (error: ConnectDialogError | null) => void;
  setRawError: (message: string) => void;
  onOpenChange: (open: boolean) => void;
  onProviderModelsRefresh: (
    request: ProviderModelsRefreshRequest,
  ) => Promise<ProviderModelsRefreshResponse>;
  onProviderModelsAdd: (request: ProviderModelsAddRequest) => Promise<ProviderModelsAddResponse>;
  onConnected?: (instanceId: string) => void;
};

export function useProviderModelSync({
  existingInstanceId,
  hasCatalogModels,
  hasManualModels,
  open,
  setPhase,
  setErrorState,
  setRawError,
  onOpenChange,
  onProviderModelsRefresh,
  onProviderModelsAdd,
  onConnected,
}: UseProviderModelSyncParams) {
  const [connectedInstanceId, setConnectedInstanceId] = useState<string | null>(
    existingInstanceId ?? null,
  );
  const [syncingModels, setSyncingModels] = useState(false);
  const connectedInSessionRef = useRef<string | null>(null);
  const dialogRunRef = useRef(0);

  const invalidateDialogRun = useCallback(() => {
    dialogRunRef.current += 1;
  }, []);

  const beginDialogRun = useCallback(() => {
    const runId = ++dialogRunRef.current;
    return () => dialogRunRef.current !== runId;
  }, []);

  useEffect(() => {
    if (!open) {
      dialogRunRef.current += 1;
    }
  }, [open]);

  useEffect(
    () => () => {
      dialogRunRef.current += 1;
    },
    [],
  );

  const syncModelsAfterConnect = useCallback(
    async (instanceId: string, isCancelled: () => boolean) => {
      setConnectedInstanceId(instanceId);
      setErrorState(null);
      if (!hasCatalogModels) {
        setSyncingModels(false);
        if (hasManualModels) {
          setPhase("models");
        } else {
          onOpenChange(false);
        }
        return;
      }

      setSyncingModels(true);
      try {
        const refreshed = await onProviderModelsRefresh({ instanceId, force: true });
        if (isCancelled()) {
          return;
        }
        if (refreshed.models.length > 0) {
          await onProviderModelsAdd({
            instanceId,
            models: refreshed.models.map((model) => ({ name: model.name })),
            setActiveModel: true,
          });
          if (isCancelled()) {
            return;
          }
          onConnected?.(instanceId);
          onOpenChange(false);
          return;
        }
        if (hasManualModels) {
          setPhase("models");
          return;
        }
        onOpenChange(false);
      } catch (error) {
        if (isCancelled()) {
          return;
        }
        if (hasManualModels) {
          setPhase("models");
          return;
        }
        setRawError(error instanceof Error ? error.message : String(error));
      } finally {
        if (!isCancelled()) {
          setSyncingModels(false);
        }
      }
    },
    [
      hasCatalogModels,
      hasManualModels,
      onConnected,
      onOpenChange,
      onProviderModelsAdd,
      onProviderModelsRefresh,
      setErrorState,
      setPhase,
      setRawError,
    ],
  );

  const retryConnectedModels = useCallback(
    (instanceId: string) => {
      const isCancelled = beginDialogRun();
      void syncModelsAfterConnect(instanceId, isCancelled);
    },
    [beginDialogRun, syncModelsAfterConnect],
  );

  return {
    connectedInstanceId,
    syncingModels,
    setSyncingModels,
    connectedInSessionRef,
    invalidateDialogRun,
    beginDialogRun,
    syncModelsAfterConnect,
    retryConnectedModels,
  };
}
