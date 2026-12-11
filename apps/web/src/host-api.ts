import type { HostApi } from "@spiritagent/api/host-api";
import { createElectronHostApi, isElectronHostBridgeAvailable } from "./adapters/electron";
import { createWebHostApi } from "./adapters/web";

export type { HostApi } from "@spiritagent/api/host-api";

export async function createHostApi(): Promise<HostApi> {
  if (isElectronHostBridgeAvailable()) {
    return createElectronHostApi();
  }

  return createWebHostApi();
}
