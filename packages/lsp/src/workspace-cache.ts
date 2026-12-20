import path from "node:path";

import { LspService, type LspUserConfig } from "./service.js";

export function lspUserConfigFromEnabled(enabled: boolean): LspUserConfig {
  return { enabled };
}

export function sharedLspServiceForWorkspace(
  cache: Map<string, LspService>,
  workspaceRoot: string,
  userConfig: LspUserConfig,
): LspService {
  const key = path.resolve(workspaceRoot);
  let service = cache.get(key);
  if (!service) {
    service = new LspService(key, undefined, userConfig);
    cache.set(key, service);
    return service;
  }

  const previousEnabled = service.getUserConfig().enabled;
  service.setUserConfig(userConfig);
  if (previousEnabled !== userConfig.enabled) {
    service.resetProbe();
  }
  return service;
}

export async function ensureLspServiceReady(service: LspService): Promise<LspService | undefined> {
  if (!service.getUserConfig().enabled) {
    service.resetProbe();
    return undefined;
  }

  const ready = await service.probe();
  return ready ? service : undefined;
}

export async function disposeLspServicesExcept(
  cache: Map<string, LspService>,
  keepWorkspaceRoot?: string,
): Promise<void> {
  const keepKey = keepWorkspaceRoot ? path.resolve(keepWorkspaceRoot) : undefined;
  const toDispose: LspService[] = [];
  for (const [key, service] of Array.from(cache.entries())) {
    if (keepKey !== undefined && key === keepKey) {
      continue;
    }
    cache.delete(key);
    toDispose.push(service);
  }
  await Promise.all(toDispose.map((service) => service.dispose()));
}

export async function disposeAllLspServices(cache: Map<string, LspService>): Promise<void> {
  const toDispose = Array.from(cache.values());
  cache.clear();
  await Promise.all(toDispose.map((service) => service.dispose()));
}
