import type { McpExtraConfigProvider } from "@spiritagent/agent-core";
import {
  collectEnabledExtensionInstructionContributions,
  type HostExtensionManager,
} from "@spiritagent/extensions";
import type { ExtensionStateStore } from "@spiritagent/extensions/storage";

export { McpRegistry } from "@spiritagent/mcp/registry";

export interface ExtensionMcpSource {
  manager: Pick<HostExtensionManager, "list">;
  stateStore?: Pick<ExtensionStateStore, "loadSecret">;
}

/**
 * Provides extension-contributed MCP server configurations by reading from the
 * Daemon's single shared `HostExtensionManager` and `ExtensionStateStore`.
 */
export function createExtensionMcpExtraConfigs(source: ExtensionMcpSource): McpExtraConfigProvider {
  return async () => {
    const contributions = await collectEnabledExtensionInstructionContributions(
      await source.manager.list(),
      undefined,
      {
        loadSecret: (extensionId, key) =>
          source.stateStore?.loadSecret?.(extensionId, key) ?? Promise.resolve(undefined),
      },
    );
    return {
      servers: contributions.mcp.servers,
      extensionServerOwnership: contributions.mcpOwnership,
    };
  };
}
