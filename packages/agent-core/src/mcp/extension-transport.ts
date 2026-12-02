import type { Transport } from "@modelcontextprotocol/client";

/** An MCP server an extension hosts, addressed by the extension and its contribution name. */
export interface McpExtensionServerTarget {
  extensionId: string;
  server: string;
}

/**
 * Connects MCP clients to extension-hosted servers. A host (Desktop, or the daemon itself for
 * headless hosts) serves a target while attached; each `open` is one logical MCP connection.
 */
export interface McpExtensionTransportProvider {
  isAvailable(target: McpExtensionServerTarget): boolean;
  /** Throws when no host serves the target. */
  open(target: McpExtensionServerTarget): Transport;
  /** Called when a target starts or stops being served. */
  onAvailabilityChange(listener: (target: McpExtensionServerTarget) => void): () => void;
}

export function mcpExtensionServerKey(target: McpExtensionServerTarget): string {
  return `${target.extensionId}\u0000${target.server}`;
}

export class McpExtensionServerUnavailableError extends Error {
  constructor(target: McpExtensionServerTarget) {
    super(`The ${target.server} MCP server of ${target.extensionId} is not running in any host.`);
    this.name = "McpExtensionServerUnavailableError";
  }
}
