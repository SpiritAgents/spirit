import { McpServerStatusStore } from "./status-store.js";
import type {
  McpResourceIndexEntry,
  McpToolIndexEntry,
  ResolvedMcpServerConfig,
  ToolAgentMcpToolCatalogSnapshot,
} from "./types.js";
import { buildMcpToolCatalogSnapshot } from "./catalog-snapshot.js";

export function buildMcpToolCatalogSnapshotForTest(
  indexEntries: McpToolIndexEntry[],
  statusStore: McpServerStatusStore,
  resolvedServers: Record<string, ResolvedMcpServerConfig>,
  resourceEntries: McpResourceIndexEntry[] = [],
): ToolAgentMcpToolCatalogSnapshot {
  return buildMcpToolCatalogSnapshot(indexEntries, resourceEntries, statusStore, resolvedServers);
}
