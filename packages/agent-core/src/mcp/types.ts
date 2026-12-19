export interface McpCapabilityToggles {
  tools: boolean;
  resources: boolean;
  prompts: boolean;
}

export interface McpStdioTransportConfig {
  type: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  timeoutMs?: number;
  stderr?: "inherit" | "pipe";
}

export interface McpHttpTransportConfig {
  type: "http";
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

/**
 * A server an extension hosts in-process. Only extension contributions may declare it; the
 * extension id and server name are filled in when the contribution is collected.
 */
export interface McpExtensionTransportConfig {
  type: "extension";
  extensionId?: string;
  server?: string;
  timeoutMs?: number;
}

export type McpTransportConfig =
  | McpStdioTransportConfig
  | McpHttpTransportConfig
  | McpExtensionTransportConfig;

export interface McpServerConfig {
  displayName?: string;
  enabled?: boolean;
  capabilities?: Partial<McpCapabilityToggles>;
  transport: McpTransportConfig;
}

export interface McpConfigFile {
  servers: Record<string, McpServerConfig>;
}

export interface ResolvedMcpStdioTransportConfig {
  type: "stdio";
  command: string;
  args: string[];
  env: Record<string, string>;
  stderr: "inherit" | "pipe";
  cwd?: string;
  timeoutMs?: number;
}

export interface ResolvedMcpHttpTransportConfig {
  type: "http";
  url: string;
  headers: Record<string, string>;
  timeoutMs?: number;
}

export interface ResolvedMcpExtensionTransportConfig {
  type: "extension";
  extensionId: string;
  server: string;
  timeoutMs?: number;
}

export type ResolvedMcpTransportConfig =
  | ResolvedMcpStdioTransportConfig
  | ResolvedMcpHttpTransportConfig
  | ResolvedMcpExtensionTransportConfig;

export interface ResolvedMcpServerConfig {
  name: string;
  displayName: string;
  enabled: boolean;
  capabilities: McpCapabilityToggles;
  transport: ResolvedMcpTransportConfig;
}

export type McpServerRuntimeState = "disabled" | "idle" | "loading" | "ready" | "error";
export type McpRegistryRuntimeState = "idle" | "loading" | "ready" | "error";

export interface McpServerStatus {
  name: string;
  displayName: string;
  enabled: boolean;
  state: McpServerRuntimeState;
  transportSummary: string;
  capabilitySummary: string;
  cachedTools: number;
  lastError?: string;
}

export interface McpRegistrySnapshot {
  revision: number;
  state: McpRegistryRuntimeState;
  configuredServers: number;
  loadedServers: number;
  cachedTools: number;
  lastError?: string;
}

export interface McpClientInfo {
  name: string;
  version: string;
}

export interface McpToolApprovalAnnotations {
  readOnlyHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolIndexEntry {
  eager?: boolean;
  languageModelArgument?: string;
  server: string;
  displayName: string;
  /** `serverInfo.title` from the server's initialize result, when advertised. */
  serverTitle?: string;
  toolName: string;
  /** Human-readable tool name: the tool's `title`, else `annotations.title`. */
  title?: string;
  description: string;
  inputSchema: import("../ports.js").JsonValue;
  /** Schema for the tool's structuredContent, when advertised by tools/list. */
  outputSchema?: import("../ports.js").JsonObject;
  annotations?: McpToolApprovalAnnotations;
  ui?: import("./apps.js").McpToolUiMeta;
  /** `spirit/access` declaration; see ./access.ts. */
  access?: import("./access.js").McpToolAccess;
  /** Native progress display declared by an extension-hosted tool. */
  card?: import("./tool-card.js").McpToolCard;
  /** `spirit/provider` visibility scope; see ./provider.ts. */
  providerScope?: import("./provider.js").McpProviderScope;
}

export interface ToolAgentMcpToolCatalogToolEntry {
  name: string;
  description: string;
  eager?: boolean;
}

export interface ToolAgentMcpResourceCatalogEntry {
  uri: string;
  name: string;
  description?: string;
  mimeTypes?: string[];
}

export interface McpResourceIndexEntry {
  server: string;
  uri: string;
  name: string;
  description?: string;
  mimeTypes?: string[];
  isMcpAppUi?: boolean;
  /** Server-level `spirit/provider` visibility scope; see ./provider.ts. */
  providerScope?: import("./provider.js").McpProviderScope;
}

export interface ToolAgentMcpToolCatalogServerEntry {
  name: string;
  displayName: string;
  state: McpServerRuntimeState;
  lastError?: string;
  tools: ToolAgentMcpToolCatalogToolEntry[];
  resources: ToolAgentMcpResourceCatalogEntry[];
}

export interface ToolAgentBuiltInToolCatalogServerEntry {
  name: string;
  displayName: string;
  tools: ToolAgentMcpToolCatalogToolEntry[];
}

export interface ToolAgentMcpToolCatalogSnapshot {
  servers: ToolAgentMcpToolCatalogServerEntry[];
  builtInServers?: ToolAgentBuiltInToolCatalogServerEntry[];
  builtInToolCount?: number;
  reservedRootKeys?: readonly string[];
  totalToolCount: number;
  totalResourceCount: number;
}
