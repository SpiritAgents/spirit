import { useCallback } from "react";
import type { HostApi } from "@/host-api";
import { describeError, type BusyAction } from "./helpers";

export interface UseRemoteControlRuntimeOptions {
  api: HostApi | null;
  setBusyAction: (action: BusyAction) => void;
  setRuntimeError: (message: string) => void;
}

export function useRemoteControlRuntime({
  api,
  setBusyAction,
  setRuntimeError,
}: UseRemoteControlRuntimeOptions) {
  const revokeRemoteControlDevice = useCallback(
    async (deviceId: string) => {
      if (!api?.revokeRemoteControlDevice) {
        return;
      }
      setBusyAction("remoteControl");
      try {
        await api.revokeRemoteControlDevice(deviceId);
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, setBusyAction, setRuntimeError],
  );

  const pairRemoteControl = useCallback(
    async (request: { name?: string; origin: string; output?: "svg" | "terminal" }) => {
      if (!api?.pairRemoteControl) {
        throw new Error("Remote Control pairing is unavailable.");
      }
      setBusyAction("remoteControl");
      try {
        return await api.pairRemoteControl(request);
      } catch (error) {
        setRuntimeError(describeError(error));
        throw error;
      } finally {
        setBusyAction("");
      }
    },
    [api, setBusyAction, setRuntimeError],
  );

  const approveRemoteControlPairing = useCallback(
    async (pairingId: string) => {
      if (!api?.approveRemoteControlPairing) {
        throw new Error("Remote Control is unavailable.");
      }
      try {
        return await api.approveRemoteControlPairing(pairingId);
      } catch (error) {
        setRuntimeError(describeError(error));
        throw error;
      }
    },
    [api, setRuntimeError],
  );

  const rejectRemoteControlPairing = useCallback(
    async (pairingId: string) => {
      if (!api?.rejectRemoteControlPairing) {
        throw new Error("Remote Control is unavailable.");
      }
      try {
        return await api.rejectRemoteControlPairing(pairingId);
      } catch (error) {
        setRuntimeError(describeError(error));
        throw error;
      }
    },
    [api, setRuntimeError],
  );

  const cancelRemoteControlPairing = useCallback(
    async (pairingId: string) => {
      if (!api?.cancelRemoteControlPairing) {
        return;
      }
      try {
        await api.cancelRemoteControlPairing(pairingId);
      } catch (error) {
        setRuntimeError(describeError(error));
      }
    },
    [api, setRuntimeError],
  );

  return {
    revokeRemoteControlDevice,
    pairRemoteControl,
    approveRemoteControlPairing,
    rejectRemoteControlPairing,
    cancelRemoteControlPairing,
  };
}
