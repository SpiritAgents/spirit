import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { isLocalLoopbackHost } from "@/lib/provider-model-profiles";
import type {
  ProviderAuthBeginRequest,
  ProviderAuthBeginResponse,
  ProviderAuthCancelRequest,
  ProviderAuthPollRequest,
  ProviderAuthPollResponse,
  ProviderConnectRequest,
  ProviderConnectResponse,
} from "@spiritagent/api/types";

import type { ConnectAuthStepState, ConnectDialogError, ConnectPhase } from "./types";

type UseProviderHeadlessAuthParams = {
  extensionId: string;
  providerId: string;
  existingInstanceId?: string;
  existingLabel?: string;
  open: boolean;
  phase: ConnectPhase;
  autoStartAuth: boolean;
  setPhase: (phase: ConnectPhase) => void;
  setErrorState: (error: ConnectDialogError | null) => void;
  setSyncingModels: (syncing: boolean) => void;
  connectedInSessionRef: RefObject<string | null>;
  onInvalidateDialogRun: () => void;
  getInitialAuthConfig: () => Record<string, unknown>;
  openExternal: (url: string) => void;
  syncModelsAfterConnect: (instanceId: string, isCancelled: () => boolean) => Promise<void>;
  onProviderAuthBegin: (request: ProviderAuthBeginRequest) => Promise<ProviderAuthBeginResponse>;
  onProviderAuthPoll: (request: ProviderAuthPollRequest) => Promise<ProviderAuthPollResponse>;
  onProviderAuthCancel: (request: ProviderAuthCancelRequest) => Promise<{ ok: true }>;
  onProviderConnect: (request: ProviderConnectRequest) => Promise<ProviderConnectResponse>;
  onConnected?: (instanceId: string) => void;
};

function toFailedAuthStep(
  current: ProviderAuthBeginResponse | ProviderAuthPollResponse,
): Extract<ConnectAuthStepState, { type: "failed" }> {
  if (current.step?.type === "failed") {
    return {
      type: "failed",
      message: current.step.message,
      ...(current.step.code ? { code: current.step.code } : {}),
    };
  }
  if (current.status === "cancelled") {
    return { type: "failed", messageKey: "settings.providerAuthErrorCancelled" };
  }
  return { type: "failed", messageKey: "settings.providerAuthFailed" };
}

export type UseProviderHeadlessAuthResult = {
  authStep: ConnectAuthStepState | null;
  authRunning: boolean;
  startHeadlessAuth: (baseConfig: Record<string, unknown>) => Promise<void>;
  cancelRunningAuth: () => void;
};

export function useProviderHeadlessAuth({
  extensionId,
  providerId,
  existingInstanceId,
  existingLabel,
  open,
  phase,
  autoStartAuth,
  setPhase,
  setErrorState,
  setSyncingModels,
  connectedInSessionRef,
  onInvalidateDialogRun,
  getInitialAuthConfig,
  openExternal,
  syncModelsAfterConnect,
  onProviderAuthBegin,
  onProviderAuthPoll,
  onProviderAuthCancel,
  onProviderConnect,
  onConnected,
}: UseProviderHeadlessAuthParams): UseProviderHeadlessAuthResult {
  const [authStep, setAuthStep] = useState<ConnectAuthStepState | null>(null);
  const [authRunning, setAuthRunning] = useState(false);

  const authSessionIdRef = useRef<string | null>(null);
  const authAttemptRef = useRef(0);
  const openedAuthUrlsRef = useRef(new Set<string>());
  const autoAuthLaunchedRef = useRef(false);

  const getInitialAuthConfigRef = useRef(getInitialAuthConfig);
  useLayoutEffect(() => {
    getInitialAuthConfigRef.current = getInitialAuthConfig;
  }, [getInitialAuthConfig]);

  const cancelRunningAuth = useCallback(() => {
    authAttemptRef.current += 1;
    onInvalidateDialogRun();
    const sessionId = authSessionIdRef.current;
    authSessionIdRef.current = null;
    setAuthRunning(false);
    setSyncingModels(false);
    if (sessionId) {
      void onProviderAuthCancel({ sessionId }).catch(() => undefined);
    }
  }, [onInvalidateDialogRun, onProviderAuthCancel, setSyncingModels]);

  const startHeadlessAuth = useCallback(
    async (baseConfig: Record<string, unknown>) => {
      cancelRunningAuth();
      const attempt = authAttemptRef.current;
      openedAuthUrlsRef.current.clear();
      setPhase("auth");
      setErrorState(null);
      setAuthStep(null);
      setAuthRunning(true);

      const loopbackAvailable = isLocalLoopbackHost();

      try {
        let current: ProviderAuthBeginResponse | ProviderAuthPollResponse =
          await onProviderAuthBegin({
            extensionId,
            providerId,
            ...(existingInstanceId ? { instanceId: existingInstanceId } : {}),
            ...(Object.keys(baseConfig).length > 0
              ? { config: baseConfig as ProviderConnectRequest["config"] }
              : {}),
            loopbackAvailable,
          });

        if (authAttemptRef.current !== attempt) {
          void onProviderAuthCancel({ sessionId: current.sessionId }).catch(() => undefined);
          return;
        }

        authSessionIdRef.current = current.sessionId;
        const resolvedInstanceId = current.instanceId;
        let mergedConfig: Record<string, unknown> = {
          ...baseConfig,
          ...current.configPatch,
        };

        while (authAttemptRef.current === attempt) {
          if (current.step) {
            setAuthStep(current.step);
            if (current.step.type === "open-url") {
              if (current.step.requiresLoopback && !loopbackAvailable) {
                setAuthRunning(false);
                setErrorState({ kind: "i18n", key: "settings.providerAuthLoopbackUnavailable" });
                return;
              }
              if (!openedAuthUrlsRef.current.has(current.step.url)) {
                openedAuthUrlsRef.current.add(current.step.url);
                openExternal(current.step.url);
              }
            }
          }

          if (current.status === "completed" || current.step?.type === "completed") {
            authSessionIdRef.current = null;
            setAuthRunning(false);
            setSyncingModels(true);
            mergedConfig = {
              ...mergedConfig,
              ...current.configPatch,
              ...(current.step?.type === "completed" ? current.step.configPatch : undefined),
            };
            const connected = await onProviderConnect({
              extensionId,
              providerId,
              instanceId: resolvedInstanceId,
              ...(existingLabel?.trim() ? { label: existingLabel.trim() } : {}),
              ...(Object.keys(mergedConfig).length > 0
                ? { config: mergedConfig as ProviderConnectRequest["config"] }
                : {}),
              skipTestConnection: true,
              primeCatalog: false,
            });
            if (authAttemptRef.current !== attempt) {
              return;
            }
            connectedInSessionRef.current = connected.instance.id;
            onConnected?.(connected.instance.id);
            await syncModelsAfterConnect(
              connected.instance.id,
              () => authAttemptRef.current !== attempt,
            );
            return;
          }

          if (
            current.status === "failed" ||
            current.status === "cancelled" ||
            current.step?.type === "failed"
          ) {
            authSessionIdRef.current = null;
            setAuthRunning(false);
            setAuthStep(toFailedAuthStep(current));
            return;
          }

          current = await onProviderAuthPoll({
            sessionId: current.sessionId,
            advance: true,
          });
          if (current.configPatch) {
            mergedConfig = { ...mergedConfig, ...current.configPatch };
          }
        }
      } catch (error) {
        if (authAttemptRef.current !== attempt) {
          return;
        }
        authSessionIdRef.current = null;
        setAuthRunning(false);
        setSyncingModels(false);
        const message = error instanceof Error ? error.message : String(error);
        const isLoopbackError = /loopback/i.test(message);
        setAuthStep(
          isLoopbackError
            ? { type: "failed", messageKey: "settings.providerAuthLoopbackUnavailable" }
            : { type: "failed", message },
        );
      }
    },
    [
      cancelRunningAuth,
      connectedInSessionRef,
      existingInstanceId,
      existingLabel,
      extensionId,
      onConnected,
      onProviderAuthBegin,
      onProviderAuthCancel,
      onProviderAuthPoll,
      onProviderConnect,
      openExternal,
      providerId,
      setErrorState,
      setPhase,
      setSyncingModels,
      syncModelsAfterConnect,
    ],
  );

  // Auto-launch headless authorization immediately when no required pre-fields exist
  useEffect(() => {
    if (!open || !autoStartAuth || phase !== "auth" || autoAuthLaunchedRef.current) {
      return;
    }
    autoAuthLaunchedRef.current = true;
    void startHeadlessAuth(getInitialAuthConfigRef.current());
    return () => {
      autoAuthLaunchedRef.current = false;
    };
  }, [autoStartAuth, open, phase, startHeadlessAuth]);

  // Cancel any in-flight auth session when dialog closes
  useEffect(() => {
    if (!open) {
      authAttemptRef.current += 1;
      onInvalidateDialogRun();
      const sessionId = authSessionIdRef.current;
      authSessionIdRef.current = null;
      if (sessionId) {
        void onProviderAuthCancel({ sessionId }).catch(() => undefined);
      }
    }
  }, [onInvalidateDialogRun, onProviderAuthCancel, open]);

  // Cancel any in-flight auth session when dialog unmounts
  useEffect(
    () => () => {
      authAttemptRef.current += 1;
      onInvalidateDialogRun();
      const sessionId = authSessionIdRef.current;
      authSessionIdRef.current = null;
      if (sessionId) {
        void onProviderAuthCancel({ sessionId }).catch(() => undefined);
      }
    },
    [onInvalidateDialogRun, onProviderAuthCancel],
  );

  return {
    authStep,
    authRunning,
    startHeadlessAuth,
    cancelRunningAuth,
  };
}
