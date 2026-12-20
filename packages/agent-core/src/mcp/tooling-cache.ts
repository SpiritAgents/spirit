import { isJsonObject } from "../json-guards.js";
import type { JsonValue } from "../ports.js";
import { parseMcpToolAccessMeta } from "./access.js";
import { parseMcpToolApprovalAnnotations } from "./approval-annotations.js";
import { isMcpAppUiResource, parseMcpToolUiMeta } from "./apps.js";
import { aggregateListedResourcesForServer } from "./catalog-snapshot.js";
import type { SdkMcpConnection } from "./client.js";
import { parseMcpToolCardMeta } from "./tool-card.js";
import {
  parseMcpServerProviderScope,
  parseMcpToolProviderScope,
  type McpProviderScope,
} from "./provider.js";
import type {
  McpResourceIndexEntry,
  McpServerRuntimeState,
  McpToolIndexEntry,
  ResolvedMcpServerConfig,
} from "./types.js";

export interface McpPromptCatalogEntry {
  name: string;
  title?: string;
  description?: string;
  arguments: Array<{
    name: string;
    description?: string;
    required: boolean;
  }>;
}

export interface McpServerDiscoveryStatus {
  state: McpServerRuntimeState;
  cachedTools: number;
  lastError?: string;
}

export interface UserMcpToolingCacheEntry {
  digest: string;
  indexEntries: McpToolIndexEntry[];
  resourceEntries: McpResourceIndexEntry[];
  prompts: Map<string, McpPromptCatalogEntry[]>;
  serverProviderScopes: Map<string, McpProviderScope>;
  serverStates: Map<string, McpServerDiscoveryStatus>;
}

/** User-scope MCP tooling is shared across workspace McpService instances (desktop session switches). */
let sharedUserMcpToolingCache: UserMcpToolingCacheEntry | undefined;

export function invalidateSharedUserMcpToolingCache(): void {
  sharedUserMcpToolingCache = undefined;
}

export function invalidateSharedUserMcpToolingCacheIfDigestMismatch(digest: string): void {
  if (sharedUserMcpToolingCache && sharedUserMcpToolingCache.digest !== digest) {
    sharedUserMcpToolingCache = undefined;
  }
}

export function readSharedUserMcpToolingCache(
  digest: string,
): UserMcpToolingCacheEntry | undefined {
  if (!sharedUserMcpToolingCache || sharedUserMcpToolingCache.digest !== digest) {
    return undefined;
  }
  if (
    !Array.isArray(sharedUserMcpToolingCache.resourceEntries) ||
    !(sharedUserMcpToolingCache.serverProviderScopes instanceof Map)
  ) {
    // After an in-process hot update the old cache lacks fields; discard it and rediscover.
    sharedUserMcpToolingCache = undefined;
    return undefined;
  }
  return sharedUserMcpToolingCache;
}

export function writeSharedUserMcpToolingCache(entry: UserMcpToolingCacheEntry): void {
  sharedUserMcpToolingCache = entry;
}

export function findToolIndexEntry(
  entries: McpToolIndexEntry[],
  serverName: string,
  toolName: string,
): McpToolIndexEntry | undefined {
  return entries.find((entry) => entry.server === serverName && entry.toolName === toolName);
}

/** Discovers tools, resources, prompts, and provider scope from an already connected server. */
export async function discoverConnectedServerTooling(
  server: ResolvedMcpServerConfig,
  connection: SdkMcpConnection,
  ownerExtensionId: string | undefined,
  indexEntries: McpToolIndexEntry[],
  resourceEntries: McpResourceIndexEntry[],
  prompts: Map<string, McpPromptCatalogEntry[]>,
  serverProviderScopes: Map<string, McpProviderScope>,
): Promise<number> {
  const capabilities = connection.serverCapabilities;
  const serverTitle = connection.serverVersion?.title?.trim() || undefined;
  const serverProviderScope = parseMcpServerProviderScope(capabilities, ownerExtensionId);
  if (serverProviderScope) {
    serverProviderScopes.set(server.name, serverProviderScope);
  } else {
    serverProviderScopes.delete(server.name);
  }

  const [toolsResult, resourcesResult, promptsResult] = await Promise.all([
    server.capabilities.tools && capabilities?.tools !== undefined
      ? connection.listTools()
      : Promise.resolve({ tools: [] }),
    server.capabilities.resources && capabilities?.resources !== undefined
      ? connection.listResources()
      : Promise.resolve({ resources: [] }),
    server.capabilities.prompts && capabilities?.prompts !== undefined
      ? connection.listPrompts()
      : Promise.resolve({ prompts: [] }),
  ]);

  const discoveredTools = toolsResult.tools;
  const discoveredResources = resourcesResult.resources;
  const discoveredPrompts = promptsResult.prompts;

  const referencedUiUris = new Set<string>();
  for (const tool of discoveredTools) {
    const description =
      tool.description ?? `MCP tool ${tool.name} from server ${server.displayName}.`;
    const inputSchema: JsonValue = isJsonObject(tool.inputSchema)
      ? tool.inputSchema
      : {
          type: "object",
          additionalProperties: true,
        };
    const annotations = parseMcpToolApprovalAnnotations(tool.annotations);
    const ui = parseMcpToolUiMeta(tool as { _meta?: Record<string, unknown> });
    const extensionMeta =
      server.transport.type === "extension" && ownerExtensionId !== undefined
        ? (tool as Record<string, unknown>)["_meta"]
        : undefined;
    const codeMode = isJsonObject(extensionMeta) ? extensionMeta["spirit/codeMode"] : undefined;
    const access = parseMcpToolAccessMeta(extensionMeta);
    const card = parseMcpToolCardMeta(extensionMeta);
    const providerScope =
      parseMcpToolProviderScope((tool as Record<string, unknown>)["_meta"], ownerExtensionId) ??
      serverProviderScope;
    if (ui?.resourceUri) {
      referencedUiUris.add(ui.resourceUri);
    }

    const title = tool.title?.trim() || tool.annotations?.title?.trim() || undefined;
    indexEntries.push({
      server: server.name,
      displayName: server.displayName,
      ...(serverTitle ? { serverTitle } : {}),
      toolName: tool.name,
      ...(title ? { title } : {}),
      description,
      inputSchema,
      ...(isJsonObject(tool.outputSchema) ? { outputSchema: tool.outputSchema } : {}),
      ...(annotations ? { annotations } : {}),
      ...(ui ? { ui } : {}),
      ...(isJsonObject(codeMode) && codeMode.eager === true ? { eager: true } : {}),
      ...(isJsonObject(codeMode) && typeof codeMode.languageModelArgument === "string"
        ? { languageModelArgument: codeMode.languageModelArgument }
        : {}),
      ...(access ? { access } : {}),
      ...(card ? { card } : {}),
      ...(providerScope ? { providerScope } : {}),
    });
  }

  resourceEntries.push(
    ...aggregateListedResourcesForServer(
      server.name,
      discoveredResources.map((resource) => ({
        uri: resource.uri,
        name: resource.name,
        ...(resource.description === undefined ? {} : { description: resource.description }),
        ...(resource.mimeType === undefined ? {} : { mimeType: resource.mimeType }),
        ...(isMcpAppUiResource(
          {
            uri: resource.uri,
            ...(resource.mimeType === undefined ? {} : { mimeType: resource.mimeType }),
          },
          referencedUiUris,
        )
          ? { isMcpAppUi: true }
          : {}),
        ...(serverProviderScope ? { providerScope: serverProviderScope } : {}),
      })),
    ),
  );

  prompts.set(
    server.name,
    discoveredPrompts.map((prompt) => ({
      name: prompt.name,
      ...(prompt.title === undefined ? {} : { title: prompt.title }),
      ...(prompt.description === undefined ? {} : { description: prompt.description }),
      arguments: (prompt.arguments ?? []).map((argument) => ({
        name: argument.name,
        ...(argument.description === undefined ? {} : { description: argument.description }),
        required: argument.required ?? false,
      })),
    })),
  );

  return discoveredTools.length;
}
