import type {
  DesktopWebHostPolicySnapshot,
  DesktopWebHostStatusSnapshot,
} from "@spiritagent/api/types";
import {
  DEFAULT_REMOTE_CONTROL_HOST,
  DEFAULT_REMOTE_CONTROL_PORT,
} from "@spiritagent/remote-control";
import {
  closeAllRemoteControlConnections,
  closeRemoteControlConnections,
  closeUnlistedRemoteControlConnections,
  isRemoteControlDeviceOnline,
  registerRemoteControlConnection,
} from "@spiritagent/remote-control";

export const DESKTOP_WEB_HOST_POLICY: DesktopWebHostPolicySnapshot = {
  healthRequiresAuth: true,
  cors: "same-origin",
  allowHttpLan: true,
  allowRemoteControl: true,
};

let runtimeStatus: DesktopWebHostStatusSnapshot = {
  state: "stopped",
  host: DEFAULT_REMOTE_CONTROL_HOST,
  port: DEFAULT_REMOTE_CONTROL_PORT,
};

export function setDesktopWebHostRuntimeStatus(status: DesktopWebHostStatusSnapshot): void {
  runtimeStatus = { ...status };
}

export function getDesktopWebHostRuntimeStatus(): DesktopWebHostStatusSnapshot {
  return { ...runtimeStatus };
}

export function registerDesktopWebHostDeviceConnection(
  deviceId: string,
  close: () => void,
): () => void {
  return registerRemoteControlConnection(deviceId, close);
}

export type DesktopWebHostRevocationEvent =
  | { kind: "device"; deviceId: string }
  | { kind: "unlisted"; allowedDeviceIds: ReadonlySet<string> }
  | { kind: "all" };

const revocationListeners = new Set<(event: DesktopWebHostRevocationEvent) => void>();

export function subscribeDesktopWebHostDeviceRevocation(
  listener: (event: DesktopWebHostRevocationEvent) => void,
): () => void {
  revocationListeners.add(listener);
  return () => {
    revocationListeners.delete(listener);
  };
}

function notifyRevocationListeners(event: DesktopWebHostRevocationEvent): void {
  for (const listener of revocationListeners) {
    listener(event);
  }
}

export function closeDesktopWebHostDeviceConnections(deviceId: string): void {
  closeRemoteControlConnections(deviceId);
  notifyRevocationListeners({ kind: "device", deviceId });
}

export function closeDesktopWebHostUnlistedDeviceConnections(
  allowedDeviceIds: ReadonlySet<string>,
): void {
  closeUnlistedRemoteControlConnections(allowedDeviceIds);
  notifyRevocationListeners({ kind: "unlisted", allowedDeviceIds });
}

export function closeAllDesktopWebHostDeviceConnections(): void {
  closeAllRemoteControlConnections();
  notifyRevocationListeners({ kind: "all" });
}

export function isDesktopWebHostDeviceOnline(deviceId: string): boolean {
  return isRemoteControlDeviceOnline(deviceId);
}
