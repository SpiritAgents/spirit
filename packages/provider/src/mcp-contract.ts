import type { JsonObject } from "./types.js";

/**
 * MCP capability / `_meta` key binding a server or tool to a Spirit provider and passing
 * the active provider instance ID on `tools/call`.
 */
export const SPIRIT_PROVIDER_KEY = "spirit/provider" as const;

/** Static summary of one configured provider instance exposed to provider-owned MCP servers. */
export interface ProviderInstanceSummary {
  instanceId: string;
  provider: string;
  label?: string;
  config: JsonObject;
}

/**
 * Scoped provider-instance accessor injected into extension-hosted MCP servers.
 * Only exposes enabled instances owned by the extension.
 */
export interface ProviderInstancesAccessor {
  listInstances(providerId?: string): Promise<ProviderInstanceSummary[]>;
  getInstanceConfig(instanceId: string): Promise<JsonObject | undefined>;
  getCredential(instanceId: string, slot: string): Promise<string | undefined>;
  updateCredential?(
    instanceId: string,
    slot: string,
    updater: (current: string | undefined) => string | undefined | Promise<string | undefined>,
  ): Promise<string | undefined>;
}

/** MCP `capabilities.experimental` / tool `_meta` scope declaration for a provider. */
export type ProviderScopeMeta = Readonly<{
  [SPIRIT_PROVIDER_KEY]: Readonly<{ provider: string }>;
}>;

/** Builds the canonical `spirit/provider` scope object for an MCP server or tool. */
export function providerScope(providerId: string): ProviderScopeMeta {
  return {
    [SPIRIT_PROVIDER_KEY]: { provider: providerId },
  };
}

/**
 * Reads the active provider instance ID forwarded by the host in MCP tool call `_meta`
 * (`_meta["spirit/provider"].instanceId`). Returns `undefined` when absent or blank.
 */
export function readProviderCallInstanceId(meta: unknown): string | undefined {
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) {
    return undefined;
  }
  const providerMeta = (meta as Record<string, unknown>)[SPIRIT_PROVIDER_KEY];
  if (typeof providerMeta !== "object" || providerMeta === null || Array.isArray(providerMeta)) {
    return undefined;
  }
  const instanceId = (providerMeta as Record<string, unknown>).instanceId;
  return typeof instanceId === "string" && instanceId.trim().length > 0
    ? instanceId.trim()
    : undefined;
}
