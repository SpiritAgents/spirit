import type { McpExtraConfigProvider } from "@spiritagent/agent-core";
import {
  collectEnabledExtensionInstructionContributions,
  type HostExtensionManager,
} from "@spiritagent/extensions";
import type { ExtensionStateStore } from "@spiritagent/extensions/storage";

import type { DaemonProviderRuntime } from "./provider-runtime.js";

export { McpRegistry } from "@spiritagent/mcp/registry";

export interface ExtensionMcpSource {
  manager: Pick<HostExtensionManager, "list">;
  stateStore?: Pick<ExtensionStateStore, "loadSecret">;
  providerRuntime?: Pick<DaemonProviderRuntime, "buildProviderInstanceConfiguredPredicate">;
}

/**
 * Provides extension-contributed MCP server configurations by reading from the
 * Daemon's single shared `HostExtensionManager`, `ExtensionStateStore`, and
 * `DaemonProviderRuntime` (`requiresProviderInstance` gating).
 */
export function createExtensionMcpExtraConfigs(source: ExtensionMcpSource): McpExtraConfigProvider {
  return async () => {
    const installed = await source.manager.list();
    const isProviderInstanceConfigured = source.providerRuntime
      ? await source.providerRuntime.buildProviderInstanceConfiguredPredicate(installed)
      : undefined;
    const contributions = await collectEnabledExtensionInstructionContributions(
      installed,
      undefined,
      {
        loadSecret: (extensionId, key) =>
          source.stateStore?.loadSecret?.(extensionId, key) ?? Promise.resolve(undefined),
        ...(isProviderInstanceConfigured ? { isProviderInstanceConfigured } : {}),
      },
    );
    return {
      servers: contributions.mcp.servers,
      extensionServerOwnership: contributions.mcpOwnership,
    };
  };
}
