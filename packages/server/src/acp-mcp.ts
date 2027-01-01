import path from "node:path";
import type { McpConfigFile, McpService } from "@spiritagent/agent-core";
import { parseAcpMcpServers } from "./protocol/acp-mcp.js";

/** Keep transport credentials inside the queued callback, outside turn events and persistence. */
export type AcpMcpBinding = (
  service: McpService,
  workspaceRoot: string,
) => {
  clientId: string;
  servers: ReadonlySet<string>;
  release: () => void;
};

export function createAcpMcpBinding(
  value: unknown,
  clientId: string,
  attached: () => boolean,
): AcpMcpBinding {
  if (
    !value ||
    typeof value !== "object" ||
    !("workspaceRoot" in value) ||
    typeof value.workspaceRoot !== "string" ||
    !path.isAbsolute(value.workspaceRoot) ||
    !("servers" in value)
  ) {
    throw new Error("Invalid ACP MCP grant.");
  }
  const root = path.resolve(value.workspaceRoot);
  const config: McpConfigFile = { servers: {} };
  for (const { name, ...transport } of parseAcpMcpServers(value.servers)) {
    // Keep editor tools distinct from configured servers and their permission targets.
    config.servers[`acp_${name}`] = {
      displayName: name,
      transport: transport.type === "stdio" ? { ...transport, stderr: "pipe" } : transport,
    };
  }
  return (service, workspaceRoot) => {
    if (!attached() || path.resolve(workspaceRoot) !== root) {
      throw new Error("The ACP MCP grant expired. Retry from the editor.");
    }
    return {
      clientId,
      servers: new Set(Object.keys(config.servers)),
      release: service.bindTurnServers(config),
    };
  };
}
