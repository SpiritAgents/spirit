import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import { openExtensionView } from "@/lib/extension-view-runtime";
import type { ProviderConnectRequest, ProviderConnectResponse } from "@spiritagent/api/types";

import { isJsonRecord } from "./form-utils";
import type { ConnectDialogError, ConnectPhase, SetupViewResult } from "./types";

type UseProviderSetupViewParams = {
  extensionId: string;
  providerId: string;
  displayName: string;
  setupView?: string;
  hasCatalogModels: boolean;
  hasManualModels: boolean;
  existingInstanceId?: string;
  existingConfig?: Record<string, unknown>;
  initialPhaseProp?: "models";
  open: boolean;
  phase: ConnectPhase;
  connectedInSessionRef: RefObject<string | null>;
  setSubmitting: (submitting: boolean) => void;
  setErrorState: (error: ConnectDialogError | null) => void;
  setRawError: (message: string) => void;
  onOpenChange: (open: boolean) => void;
  onProviderConnect: (request: ProviderConnectRequest) => Promise<ProviderConnectResponse>;
  completeAfterConnect: (
    instanceId: string,
    isCancelled: () => boolean,
    options?: { hadManualModels?: boolean },
  ) => Promise<void>;
};

export type UseProviderSetupViewResult = {
  retrySetupView: () => void;
};

export function useProviderSetupView({
  extensionId,
  providerId,
  displayName,
  setupView,
  hasCatalogModels,
  hasManualModels,
  existingInstanceId,
  existingConfig,
  initialPhaseProp,
  open,
  phase,
  connectedInSessionRef,
  setSubmitting,
  setErrorState,
  setRawError,
  onOpenChange,
  onProviderConnect,
  completeAfterConnect,
}: UseProviderSetupViewParams): UseProviderSetupViewResult {
  const setupViewStartedRef = useRef(false);
  const setupViewSignalRef = useRef<{ cancelled: boolean } | null>(null);

  const displayNameRef = useRef(displayName);
  useLayoutEffect(() => {
    displayNameRef.current = displayName;
  }, [displayName]);

  const runSetupView = useCallback(
    async (signal: { cancelled: boolean }) => {
      if (!setupView) {
        return;
      }
      setupViewSignalRef.current = signal;
      try {
        const rawResult = await openExtensionView({
          extensionId,
          viewId: setupView,
          title: displayNameRef.current,
          params: {
            providerId,
            ...(existingInstanceId ? { instanceId: existingInstanceId } : {}),
            ...(existingConfig ? { config: existingConfig } : {}),
          },
        });
        if (signal.cancelled) {
          return;
        }
        const result = isJsonRecord(rawResult) ? (rawResult as SetupViewResult) : null;
        if (!result || result.dismissed === true) {
          onOpenChange(false);
          return;
        }
        setSubmitting(true);
        const manualModels = hasManualModels ? result.manualModels : undefined;
        const connected = await onProviderConnect({
          extensionId,
          providerId,
          ...(existingInstanceId ? { instanceId: existingInstanceId } : {}),
          ...(result.label?.trim() ? { label: result.label.trim() } : {}),
          ...(result.config ? { config: result.config as ProviderConnectRequest["config"] } : {}),
          ...(result.credentials ? { credentials: result.credentials } : {}),
          ...(manualModels?.length ? { manualModels } : {}),
          ...(result.skipTestConnection ? { skipTestConnection: true } : {}),
          primeCatalog: hasCatalogModels,
          setActiveModel: true,
        });
        if (signal.cancelled) {
          return;
        }
        connectedInSessionRef.current = connected.instance.id;
        await completeAfterConnect(connected.instance.id, () => signal.cancelled, {
          hadManualModels: Boolean(manualModels?.length),
        });
      } catch (error) {
        if (!signal.cancelled) {
          setRawError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (!signal.cancelled) {
          setSubmitting(false);
        }
      }
    },
    [
      completeAfterConnect,
      connectedInSessionRef,
      existingConfig,
      existingInstanceId,
      extensionId,
      hasCatalogModels,
      hasManualModels,
      onOpenChange,
      onProviderConnect,
      providerId,
      setRawError,
      setSubmitting,
      setupView,
    ],
  );

  // Auto-launch setupView when contribution declares one (StrictMode-safe cleanup resets guard)
  useEffect(() => {
    if (
      !open ||
      !setupView ||
      initialPhaseProp === "models" ||
      phase !== "setup-view" ||
      setupViewStartedRef.current
    ) {
      return;
    }
    setupViewStartedRef.current = true;
    const signal = { cancelled: false };
    void runSetupView(signal);
    return () => {
      signal.cancelled = true;
      setupViewStartedRef.current = false;
    };
  }, [initialPhaseProp, open, phase, runSetupView, setupView]);

  // Cancel any in-flight setupView when dialog closes
  useEffect(() => {
    if (!open && setupViewSignalRef.current) {
      setupViewSignalRef.current.cancelled = true;
    }
  }, [open]);

  // Cancel any in-flight setupView when dialog unmounts
  useEffect(
    () => () => {
      if (setupViewSignalRef.current) {
        setupViewSignalRef.current.cancelled = true;
      }
    },
    [],
  );

  const retrySetupView = useCallback(() => {
    setErrorState(null);
    if (setupViewSignalRef.current) {
      setupViewSignalRef.current.cancelled = true;
    }
    void runSetupView({ cancelled: false });
  }, [runSetupView, setErrorState]);

  return { retrySetupView };
}
