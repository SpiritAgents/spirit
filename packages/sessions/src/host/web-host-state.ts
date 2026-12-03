import type { DesktopWebHostPolicySnapshot, DesktopWebHostStatusSnapshot } from "../types.js";
import { DEFAULT_DESKTOP_WEB_HOST, DEFAULT_DESKTOP_WEB_PORT } from "./storage.js";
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
  host: DEFAULT_DESKTOP_WEB_HOST,
  port: DEFAULT_DESKTOP_WEB_PORT,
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

export function closeDesktopWebHostDeviceConnections(deviceId: string): void {
  closeRemoteControlConnections(deviceId);
}

export function closeDesktopWebHostUnlistedDeviceConnections(
  allowedDeviceIds: ReadonlySet<string>,
): void {
  closeUnlistedRemoteControlConnections(allowedDeviceIds);
}

export function closeAllDesktopWebHostDeviceConnections(): void {
  closeAllRemoteControlConnections();
}

export function isDesktopWebHostDeviceOnline(deviceId: string): boolean {
  return isRemoteControlDeviceOnline(deviceId);
}
