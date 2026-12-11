import { McpServerStatusStore } from "./status-store.js";
import {
  matchesMcpProviderScope,
  type ActiveMcpProviderContext,
  type McpProviderScope,
} from "./provider.js";
import type {
  McpResourceIndexEntry,
  McpToolIndexEntry,
  ResolvedMcpServerConfig,
  ToolAgentMcpToolCatalogSnapshot,
} from "./types.js";

export const MCP_CATALOG_TOOL_LIMIT = 128;
export const MCP_CATALOG_RESOURCE_LIMIT = 128;

export function aggregateListedResourcesForServer(
  serverName: string,
  resources: Array<{
    uri: string;
    name: string;
    description?: string;
    mimeType?: string;
    isMcpAppUi?: boolean;
    providerScope?: McpProviderScope;
  }>,
): McpResourceIndexEntry[] {
  const byUri = new Map<string, McpResourceIndexEntry>();

  for (const resource of resources) {
    const existing = byUri.get(resource.uri);
    const mimeTypes = new Set(existing?.mimeTypes ?? []);
    if (typeof resource.mimeType === "string" && resource.mimeType.trim()) {
      mimeTypes.add(resource.mimeType.trim());
    }
    const isMcpAppUi = existing?.isMcpAppUi === true || resource.isMcpAppUi === true;
    const providerScope = resource.providerScope ?? existing?.providerScope;

    byUri.set(resource.uri, {
      server: serverName,
      uri: resource.uri,
      name: resource.name,
      ...(typeof resource.description === "string" && resource.description.trim()
        ? { description: resource.description.trim() }
        : existing?.description !== undefined
          ? { description: existing.description }
          : {}),
      ...(mimeTypes.size > 0 ? { mimeTypes: [...mimeTypes].sort() } : {}),
      ...(isMcpAppUi ? { isMcpAppUi: true } : {}),
      ...(providerScope ? { providerScope } : {}),
    });
  }

  return [...byUri.values()];
}

export function findResourceIndexEntry(
  entries: McpResourceIndexEntry[],
  serverName: string,
  uri: string,
): McpResourceIndexEntry | undefined {
  return entries.find((entry) => entry.server === serverName && entry.uri === uri);
}

export function buildMcpToolCatalogSnapshot(
  indexEntries: McpToolIndexEntry[],
  resourceEntries: McpResourceIndexEntry[],
  statusStore: McpServerStatusStore,
  resolvedServers: Record<string, ResolvedMcpServerConfig>,
  options?: {
    activeProvider?: ActiveMcpProviderContext | undefined;
    serverProviderScopes?: ReadonlyMap<string, McpProviderScope> | undefined;
  },
): ToolAgentMcpToolCatalogSnapshot {
  const filterByProvider = options !== undefined;
  const activeProvider = options?.activeProvider;
  const serverProviderScopes = options?.serverProviderScopes;

  const modelVisibleTools = indexEntries.filter(
    (entry) =>
      entry.ui?.appOnly !== true &&
      (!filterByProvider || matchesMcpProviderScope(entry.providerScope, activeProvider)),
  );
  const modelVisibleResources = resourceEntries.filter(
    (entry) =>
      entry.isMcpAppUi !== true &&
      (!filterByProvider || matchesMcpProviderScope(entry.providerScope, activeProvider)),
  );

  const groupedTools = new Map<string, McpToolIndexEntry[]>();
  for (const entry of modelVisibleTools) {
    const current = groupedTools.get(entry.server) ?? [];
    current.push(entry);
    groupedTools.set(entry.server, current);
  }

  const groupedResources = new Map<string, McpResourceIndexEntry[]>();
  for (const entry of modelVisibleResources) {
    const current = groupedResources.get(entry.server) ?? [];
    current.push(entry);
    groupedResources.set(entry.server, current);
  }

  const totalToolCount = modelVisibleTools.length;
  const truncated = totalToolCount > MCP_CATALOG_TOOL_LIMIT;
  let remainingTools = MCP_CATALOG_TOOL_LIMIT;

  const totalResourceCount = modelVisibleResources.length;
  const resourcesTruncated = totalResourceCount > MCP_CATALOG_RESOURCE_LIMIT;
  let remainingResources = MCP_CATALOG_RESOURCE_LIMIT;

  const servers = Object.values(resolvedServers)
    .filter(
      (server) =>
        server.enabled &&
        (!filterByProvider ||
          groupedTools.has(server.name) ||
          groupedResources.has(server.name) ||
          matchesMcpProviderScope(serverProviderScopes?.get(server.name), activeProvider)),
    )
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((server) => {
      const status = statusStore.get(server.name);
      const toolsForServer = groupedTools.get(server.name) ?? [];
      const visibleTools = remainingTools > 0 ? toolsForServer.slice(0, remainingTools) : [];
      remainingTools -= visibleTools.length;

      const resourcesForServer = groupedResources.get(server.name) ?? [];
      const visibleResources =
        remainingResources > 0 ? resourcesForServer.slice(0, remainingResources) : [];
      remainingResources -= visibleResources.length;

      return {
        name: server.name,
        displayName: server.displayName,
        state: status?.state ?? "idle",
        ...(status?.lastError === undefined ? {} : { lastError: status.lastError }),
        tools: visibleTools.map((tool) => ({
          name: tool.toolName,
          description: tool.description,
        })),
        resources: visibleResources.map((resource) => ({
          uri: resource.uri,
          name: resource.name,
          ...(resource.description === undefined ? {} : { description: resource.description }),
          ...(resource.mimeTypes === undefined || resource.mimeTypes.length === 0
            ? {}
            : { mimeTypes: resource.mimeTypes }),
        })),
      };
    })
    .filter(
      (server) =>
        server.tools.length > 0 || server.resources.length > 0 || server.state === "error",
    );

  return {
    servers,
    truncated,
    totalToolCount,
    resourcesTruncated,
    totalResourceCount,
  };
}
