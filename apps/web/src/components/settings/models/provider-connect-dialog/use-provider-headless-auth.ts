import { useCallback, useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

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
  hasCatalogModels: boolean;
  existingInstanceId?: string;
  existingLabel?: string;
  open: boolean;
  phase: ConnectPhase;
  autoStartAuth: boolean;
  setPhase: (phase: ConnectPhase) => void;
  setErrorState: (error: ConnectDialogError | null) => void;
  setCheckingModels: (checking: boolean) => void;
  connectedInSessionRef: RefObject<string | null>;
  onInvalidateDialogRun: () => void;
  getInitialAuthConfig: () => Record<string, unknown>;
  openExternal: (url: string) => void;
  completeAfterConnect: (
    connected: ProviderConnectResponse,
    isCancelled: () => boolean,
  ) => Promise<void>;
  onProviderAuthBegin: (request: ProviderAuthBeginRequest) => Promise<ProviderAuthBeginResponse>;
  onProviderAuthPoll: (request: ProviderAuthPollRequest) => Promise<ProviderAuthPollResponse>;
  onProviderAuthCancel: (request: ProviderAuthCancelRequest) => Promise<{ ok: true }>;
  onProviderConnect: (request: ProviderConnectRequest) => Promise<ProviderConnectResponse>;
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

type AuthReply = { authorizationCode: string } | { confirmInstall: string };

export type UseProviderHeadlessAuthResult = {
  authStep: ConnectAuthStepState | null;
  authRunning: boolean;
  startHeadlessAuth: (baseConfig: Record<string, unknown>) => Promise<void>;
  submitAuthReply: (reply: AuthReply) => void;
  cancelRunningAuth: () => void;
};

export function useProviderHeadlessAuth({
  extensionId,
  providerId,
  hasCatalogModels,
  existingInstanceId,
  existingLabel,
  open,
  phase,
  autoStartAuth,
  setPhase,
  setErrorState,
  setCheckingModels,
  connectedInSessionRef,
  onInvalidateDialogRun,
  getInitialAuthConfig,
  openExternal,
  completeAfterConnect,
  onProviderAuthBegin,
  onProviderAuthPoll,
  onProviderAuthCancel,
  onProviderConnect,
}: UseProviderHeadlessAuthParams): UseProviderHeadlessAuthResult {
  const [authStep, setAuthStep] = useState<ConnectAuthStepState | null>(null);
  const [authRunning, setAuthRunning] = useState(false);

  const authSessionIdRef = useRef<string | null>(null);
  const authAttemptRef = useRef(0);
  const openedAuthUrlsRef = useRef(new Set<string>());

  const pendingReply = useRef<((reply?: AuthReply) => void) | null>(null);
  const submitAuthReply = useCallback((reply: AuthReply) => {
    if (!pendingReply.current) return;
    const resolve = pendingReply.current;
    pendingReply.current = null;
    resolve(reply);
  }, []);

  const abortAuthAttempt = useCallback(() => {
    pendingReply.current?.();
    pendingReply.current = null;
    authAttemptRef.current += 1;
    onInvalidateDialogRun();
    const sessionId = authSessionIdRef.current;
    authSessionIdRef.current = null;
    if (sessionId) {
      void onProviderAuthCancel({ sessionId }).catch(() => undefined);
    }
    return authAttemptRef.current;
  }, [onInvalidateDialogRun, onProviderAuthCancel]);

  const cancelRunningAuth = useCallback(() => {
    abortAuthAttempt();
    setAuthRunning(false);
    setCheckingModels(false);
  }, [abortAuthAttempt, setCheckingModels]);

  const runAuthAttempt = useCallback(
    async (attempt: number, baseConfig: Record<string, unknown>) => {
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
        setAuthRunning(true);
        setErrorState(null);
        const resolvedInstanceId = current.instanceId;
        let mergedConfig: Record<string, unknown> = {
          ...baseConfig,
          ...current.configPatch,
        };

        while (authAttemptRef.current === attempt) {
          if (current.step) {
            setAuthStep(current.step);
            if (current.step.type === "open-url" || current.step.type === "authorization-code") {
              if (
                current.step.type === "open-url" &&
                current.step.requiresLoopback &&
                !loopbackAvailable
              ) {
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
            setCheckingModels(true);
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
              primeCatalog: hasCatalogModels,
              setActiveModel: true,
            });
            if (authAttemptRef.current !== attempt) {
              return;
            }
            setCheckingModels(false);
            connectedInSessionRef.current = connected.instance.id;
            await completeAfterConnect(connected, () => authAttemptRef.current !== attempt);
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

          let reply: AuthReply | undefined;
          const step = current.step;
          if (step?.type === "authorization-code" || step?.type === "install-required") {
            reply = await new Promise<AuthReply | undefined>((resolve) => {
              pendingReply.current = resolve;
            });
            if (!reply || authAttemptRef.current !== attempt) return;
            setAuthStep(
              step.type === "install-required"
                ? { type: "installing", name: step.name }
                : { type: "waiting" },
            );
          }
          current = await onProviderAuthPoll({
            sessionId: current.sessionId,
            advance: true,
            ...reply,
          });
          if (current.configPatch) {
            mergedConfig = { ...mergedConfig, ...current.configPatch };
          }
        }
      } catch (error) {
        if (authAttemptRef.current !== attempt) {
          return;
        }
        const sessionId = authSessionIdRef.current;
        authSessionIdRef.current = null;
        if (sessionId) void onProviderAuthCancel({ sessionId }).catch(() => undefined);
        setAuthRunning(false);
        setCheckingModels(false);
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
      completeAfterConnect,
      connectedInSessionRef,
      existingInstanceId,
      existingLabel,
      extensionId,
      hasCatalogModels,
      onProviderAuthBegin,
      onProviderAuthCancel,
      onProviderAuthPoll,
      onProviderConnect,
      openExternal,
      providerId,
      setCheckingModels,
      setErrorState,
    ],
  );

  const startHeadlessAuth = useCallback(
    async (baseConfig: Record<string, unknown>) => {
      cancelRunningAuth();
      const attempt = authAttemptRef.current;
      openedAuthUrlsRef.current.clear();
      setPhase("auth");
      setErrorState(null);
      setAuthStep(null);
      setAuthRunning(true);
      await runAuthAttempt(attempt, baseConfig);
    },
    [cancelRunningAuth, runAuthAttempt, setErrorState, setPhase],
  );

  const launchAutoAuth = useEffectEvent(() => {
    const attempt = abortAuthAttempt();
    openedAuthUrlsRef.current.clear();
    void runAuthAttempt(attempt, getInitialAuthConfig());
    return attempt;
  });

  const cancelAutoAuthAttempt = useEffectEvent((attempt: number) => {
    if (authAttemptRef.current === attempt) {
      abortAuthAttempt();
    }
  });

  const cancelAuthOnCloseOrUnmount = useEffectEvent(() => {
    cancelRunningAuth();
  });

  useEffect(() => {
    if (!open || !autoStartAuth || phase !== "auth") {
      return;
    }
    const attempt = launchAutoAuth();
    return () => {
      cancelAutoAuthAttempt(attempt);
    };
  }, [autoStartAuth, open, phase]);

  useEffect(() => {
    if (!open) {
      return;
    }
    return () => {
      cancelAuthOnCloseOrUnmount();
    };
  }, [open]);

  return {
    authStep,
    authRunning,
    startHeadlessAuth,
    submitAuthReply,
    cancelRunningAuth,
  };
}
