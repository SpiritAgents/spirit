import type {
  DesktopWebHostPolicySnapshot,
  DesktopWebHostStatusSnapshot,
} from "@spiritagent/api/types";
import { DEFAULT_DESKTOP_WEB_HOST, DEFAULT_DESKTOP_WEB_PORT } from "./storage.js";
import { isRemoteControlDeviceOnline } from "@spiritagent/remote-control";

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
let runtimeStatusRevision = 0;

export function setDesktopWebHostRuntimeStatus(status: DesktopWebHostStatusSnapshot): void {
  runtimeStatus = { ...status };
  runtimeStatusRevision += 1;
}

export function getDesktopWebHostRuntimeStatus(): DesktopWebHostStatusSnapshot {
  return { ...runtimeStatus };
}

export function getDesktopWebHostRuntimeStatusRevision(): number {
  return runtimeStatusRevision;
}

export function isDesktopWebHostDeviceOnline(deviceId: string): boolean {
  return isRemoteControlDeviceOnline(deviceId);
}
