import { formatTitleFromId } from "@spiritagent/agent-core/model-catalog/id-display-title";
import { WELL_KNOWN_CASING_OVERRIDES } from "@spiritagent/agent-core/model-catalog/well-known-casing";

/** Display names an MCP server advertises: `serverInfo.title` and the tool's `title`. */
export type McpToolDisplayTitles = { serverTitle?: string; toolTitle?: string };

function readableId(id: string): string {
  return formatTitleFromId(id, { casingOverrides: WELL_KNOWN_CASING_OVERRIDES });
}

/**
 * The advertised title when present, else the id in UI casing (`github` → `GitHub`). Dots
 * separate namespaces in MCP tool names, so `tabs.open` reads as `Tabs Open`.
 */
export function mcpDisplayName(id: string, title?: string): string {
  return title?.trim() || readableId(id.trim().replaceAll(".", " "));
}

/**
 * "{Server} {Tool}" for the lazy tool_call card detail. MCP segments prefer the advertised
 * titles and fall back to UI casing (`notes · search_notes` becomes `Notes Search Notes`,
 * `github · search_code` becomes `GitHub Search Code`). The MCP form drops the provider
 * segment, matching the MCP approval title; other providers keep it as a raw prefix since the
 * formatted pair alone cannot carry it.
 */
export function formatLazyToolCallDetail(
  provider: string,
  server: string,
  tool: string,
  titles?: McpToolDisplayTitles,
): string {
  const isMcp = provider === "mcp";
  const segments: Array<{ id: string; title: string | undefined }> = [
    { id: server, title: isMcp ? titles?.serverTitle : undefined },
    { id: tool, title: isMcp ? titles?.toolTitle : undefined },
  ];
  const formatted = segments
    .filter((segment) => segment.id.trim().length > 0)
    .map((segment) => mcpDisplayName(segment.id, segment.title))
    .join(" ");
  if (isMcp) {
    return formatted;
  }
  return [provider.trim(), formatted].filter((part) => part.length > 0).join(" / ");
}
