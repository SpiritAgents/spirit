import type { McpConfigScope } from "./config.js";
import type {
  McpCapabilityToggles,
  McpServerConfig,
  McpTransportConfig,
  ResolvedMcpServerConfig,
} from "./types.js";

/**
 * Wire payload types matching Rust CLI `ManagedMcpServer` (`apps/cli/src/mcp_types.rs`)
 * and `McpTransportConfig` (`apps/cli/src/mcp.rs`).
 *
 * Kept as `type` aliases so every wire object remains assignable to `JsonObject` / `JsonValue`.
 */
export type RustMcpCapabilityTogglesWire = {
  tools: boolean;
  resources: boolean;
  prompts: boolean;
};

export type RustMcpStdioTransportWire = {
  type: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  timeout_ms?: number;
};

export type RustMcpHttpTransportWire = {
  type: "http";
  url: string;
  headers?: Record<string, string>;
  timeout_ms?: number;
};

/**
 * Rust CLI's `McpTransportConfig` (`apps/cli/src/mcp.rs#L57-L78`) only defines `stdio` and
 * `http` variants. In-process `extension` transports are runtime extension contributions rather
 * than user/workspace managed servers and are omitted from Rust CLI serialization.
 */
export type RustMcpTransportWire = RustMcpStdioTransportWire | RustMcpHttpTransportWire;

export type RustMcpServerStateWire = "disabled" | "ready";

export type RustManagedMcpServerWire = {
  name: string;
  displayName: string;
  enabled: boolean;
  capabilities: RustMcpCapabilityTogglesWire;
  transport: RustMcpTransportWire;
  state: RustMcpServerStateWire;
  scope?: McpConfigScope;
};

export function serializeCapabilityTogglesForRust(
  capabilities: Partial<McpCapabilityToggles> | undefined,
): RustMcpCapabilityTogglesWire {
  return {
    tools: capabilities?.tools ?? true,
    resources: capabilities?.resources ?? true,
    prompts: capabilities?.prompts ?? true,
  };
}

export function serializeTransportConfigForRust(
  transport: McpTransportConfig,
): RustMcpTransportWire | undefined {
  switch (transport.type) {
    case "stdio":
      return {
        type: "stdio",
        command: transport.command,
        ...(transport.args === undefined ? {} : { args: transport.args }),
        ...(transport.env === undefined ? {} : { env: transport.env }),
        ...(transport.cwd === undefined ? {} : { cwd: transport.cwd }),
        ...(transport.timeoutMs === undefined ? {} : { timeout_ms: transport.timeoutMs }),
      };
    case "http":
      return {
        type: "http",
        url: transport.url,
        ...(transport.headers === undefined ? {} : { headers: transport.headers }),
        ...(transport.timeoutMs === undefined ? {} : { timeout_ms: transport.timeoutMs }),
      };
    case "extension":
      // Extension-hosted MCP servers are not represented in `apps/cli/src/mcp.rs#L57-L78`.
      return undefined;
  }
}

export function serializeManagedServerForRust(
  name: string,
  server: McpServerConfig,
  resolved: ResolvedMcpServerConfig | undefined,
  scope: McpConfigScope | undefined,
): RustManagedMcpServerWire | undefined {
  const transport = serializeTransportConfigForRust(server.transport);
  if (!transport) {
    return undefined;
  }

  const enabled = server.enabled ?? true;
  const normalizedName = resolved?.name ?? (name.trim() || name);

  return {
    name: normalizedName,
    displayName: server.displayName?.trim() || resolved?.displayName || normalizedName,
    enabled,
    capabilities: serializeCapabilityTogglesForRust(server.capabilities),
    transport,
    state: enabled ? "ready" : "disabled",
    ...(scope ? { scope } : {}),
  };
}

export function serializeManagedServersForRust(
  rawServers: Record<string, McpServerConfig>,
  resolvedServers: Record<string, ResolvedMcpServerConfig>,
  serverScopes: Record<string, McpConfigScope>,
): RustManagedMcpServerWire[] {
  const serialized: RustManagedMcpServerWire[] = [];

  for (const [name, server] of Object.entries(rawServers)) {
    const scope = serverScopes[name];
    if (scope !== "user" && scope !== "workspace") {
      continue;
    }

    const entry = serializeManagedServerForRust(name, server, resolvedServers[name], scope);
    if (entry) {
      serialized.push(entry);
    }
  }

  return serialized;
}
