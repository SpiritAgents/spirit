import { isProviderModelReady } from "@spiritagent/api/provider-readiness";
import type { ProviderListInstancesResponse } from "@spiritagent/api/types";
import { PROVIDER_LIST_INSTANCES } from "@spiritagent/server";

import { AcpDaemonConnection } from "../daemon-client.js";
import type { AcpServerConfig } from "../types.js";
import { AuthState } from "./auth-state.js";

export interface ProviderCredentialsProbe {
  call<Result = unknown>(method: string, params?: unknown): Promise<Result>;
}

function isCatalogPending(candidate: ProviderListInstancesResponse["instances"][number]): boolean {
  return candidate.catalog?.state === "unloaded" || candidate.catalog?.state === "loading";
}

/**
 * Pending catalogs can pass preflight with valid credentials. Session creation hydrates the
 * catalog and validates the active model before use.
 */
export function isProviderInstancesResponseReady(
  response: ProviderListInstancesResponse | undefined,
): boolean {
  if (!response || !Array.isArray(response.instances) || response.instances.length === 0) {
    return false;
  }

  const active = response.activeModel;
  if (active && active.providerId?.trim() && active.name?.trim()) {
    if (isProviderModelReady(response.instances, active)) {
      return true;
    }
    const target = response.instances.find(
      (candidate) => candidate.id === active.providerId.trim(),
    );
    return Boolean(
      target &&
      target.enabled &&
      target.status === "ready" &&
      target.credentialsConfigured === true &&
      isCatalogPending(target),
    );
  }

  return response.instances.some(
    (candidate) =>
      candidate.enabled &&
      candidate.status === "ready" &&
      candidate.credentialsConfigured === true &&
      (candidate.models.length > 0 || isCatalogPending(candidate)),
  );
}

export async function hasResolvableCredentialsAsync(
  target: string | ProviderCredentialsProbe,
): Promise<boolean> {
  if (typeof target !== "string") {
    try {
      const response = await target.call<ProviderListInstancesResponse>(
        PROVIDER_LIST_INSTANCES,
        {},
      );
      return isProviderInstancesResponseReady(response);
    } catch {
      return false;
    }
  }

  const connection = new AcpDaemonConnection({ dataDir: target });
  try {
    const response = await connection.call<ProviderListInstancesResponse>(
      PROVIDER_LIST_INSTANCES,
      {},
    );
    return isProviderInstancesResponseReady(response);
  } catch {
    return false;
  } finally {
    connection.close();
  }
}

export async function shouldPreAuthenticateFromSharedConfigAsync(
  target: string | ProviderCredentialsProbe,
): Promise<boolean> {
  return hasResolvableCredentialsAsync(target);
}

export async function createInitialAuthStateAsync(
  config: AcpServerConfig,
  daemon?: ProviderCredentialsProbe,
): Promise<AuthState> {
  return new AuthState(
    await shouldPreAuthenticateFromSharedConfigAsync(daemon ?? config.spiritDataDir),
  );
}

export async function canCreateSessionAsync(
  config: AcpServerConfig,
  authState: AuthState,
  daemon?: ProviderCredentialsProbe,
): Promise<boolean> {
  if (!authState.isAuthenticated()) {
    return false;
  }
  return hasResolvableCredentialsAsync(daemon ?? config.spiritDataDir);
}
