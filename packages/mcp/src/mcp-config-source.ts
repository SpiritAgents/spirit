import { readFileSync, statSync, type BigIntStats } from "node:fs";
import path from "node:path";

import {
  McpConfigError,
  McpService,
  parseMcpConfigFile,
  type McpConfigFile,
  type McpConfigSource,
  type McpServiceOptions,
} from "@spiritagent/agent-core";

import { mcpUserConfigPath, mcpWorkspaceConfigPath } from "@spiritagent/config/data-paths";
import { matchesFreshStatCache, type StatCacheFingerprint } from "./stat-cache.js";
import { computeWorkspaceMcpContentHash, isWorkspaceMcpTrustedSync } from "./trust.js";

/** A temporary grant is valid only for this service and the exact configuration it approved. */
export interface WorkspaceMcpTrustScope {
  sessionId: string;
  contentHash(): string | undefined;
}

interface CachedMcpConfigEntry extends StatCacheFingerprint {
  rawText: string;
  contentHash: string;
  config: McpConfigFile;
}

const MAX_CONFIG_CACHE_ENTRIES = 128;
const configFileCache = new Map<string, CachedMcpConfigEntry>();
const EMPTY_MCP_CONFIG: McpConfigFile = Object.freeze({ servers: Object.freeze({}) });

/** Evicts a file from the config-source stat cache after a host write. */
export function invalidateMcpConfigSourceCache(filePath: string): void {
  configFileCache.delete(path.resolve(filePath));
}

function freezeMcpConfig(config: McpConfigFile): McpConfigFile {
  for (const server of Object.values(config.servers)) {
    if (server.capabilities) {
      Object.freeze(server.capabilities);
    }
    if (server.transport.type === "stdio") {
      if (server.transport.args) Object.freeze(server.transport.args);
      if (server.transport.env) Object.freeze(server.transport.env);
    } else if (server.transport.type === "http" && server.transport.headers) {
      Object.freeze(server.transport.headers);
    }
    Object.freeze(server.transport);
    Object.freeze(server);
  }
  Object.freeze(config.servers);
  return Object.freeze(config);
}

function readConfigRaw(
  filePath: string,
): { rawText: string; contentHash: string; config: McpConfigFile } | undefined {
  const resolvedPath = path.resolve(filePath);
  let stats: BigIntStats;
  try {
    stats = statSync(resolvedPath, { bigint: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      configFileCache.delete(resolvedPath);
      return undefined;
    }
    throw new McpConfigError(`Failed to read MCP config: ${filePath}`, {
      cause: error instanceof Error ? error : undefined,
    });
  }

  const cached = configFileCache.get(resolvedPath);
  if (cached && matchesFreshStatCache(cached, stats)) {
    return cached;
  }

  try {
    const rawText = readFileSync(resolvedPath, "utf8");
    const config = freezeMcpConfig(parseMcpConfigFile(JSON.parse(rawText) as unknown));
    const contentHash = computeWorkspaceMcpContentHash(rawText);
    const entry: CachedMcpConfigEntry = {
      dev: stats.dev,
      ino: stats.ino,
      size: stats.size,
      mtimeNs: stats.mtimeNs,
      ctimeNs: stats.ctimeNs,
      rawText,
      contentHash,
      config,
    };
    if (configFileCache.size >= MAX_CONFIG_CACHE_ENTRIES) {
      configFileCache.clear();
    }
    configFileCache.set(resolvedPath, entry);
    return entry;
  } catch (error) {
    configFileCache.delete(resolvedPath);
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    if (error instanceof SyntaxError) {
      throw new McpConfigError(`Failed to parse MCP config: ${filePath}`, { cause: error });
    }
    throw new McpConfigError(`Failed to read MCP config: ${filePath}`, {
      cause: error instanceof Error ? error : undefined,
    });
  }
}

function readConfig(filePath: string): McpConfigFile {
  return readConfigRaw(filePath)?.config ?? EMPTY_MCP_CONFIG;
}

function readTrustedWorkspaceConfig(
  spiritDataDir: string,
  workspaceRoot: string,
  trust?: WorkspaceMcpTrustScope,
): McpConfigFile {
  const loaded = readConfigRaw(mcpWorkspaceConfigPath(workspaceRoot));
  if (!loaded || Object.keys(loaded.config.servers).length === 0) {
    return EMPTY_MCP_CONFIG;
  }
  // Fail-closed: workspace-declared MCP servers (.spirit/mcp.json) must be explicitly trusted
  // for their exact file content hash before they can be loaded or spawned.
  if (
    !(trust && trust.contentHash() === loaded.contentHash) &&
    !isWorkspaceMcpTrustedSync({
      spiritDataDir,
      workspaceRoot,
      rawText: loaded.rawText,
      contentHash: loaded.contentHash,
    })
  ) {
    return EMPTY_MCP_CONFIG;
  }
  return loaded.config;
}

export function createMcpConfigSource(
  spiritDataDir: string,
  workspaceRoot: string,
  trust?: WorkspaceMcpTrustScope,
): McpConfigSource {
  // User tooling cache keys strictly exclude workspace servers, so background sessions with
  // temporary workspace trust safely share the user configuration root's scopeKey.
  const scopeKey = path.resolve(spiritDataDir);
  const userConfigPath = mcpUserConfigPath(spiritDataDir);
  return {
    scopeKey,
    read(includeWorkspace) {
      return {
        user: readConfig(userConfigPath),
        workspace: includeWorkspace
          ? readTrustedWorkspaceConfig(spiritDataDir, workspaceRoot, trust)
          : EMPTY_MCP_CONFIG,
      };
    },
  };
}

export function createHostMcpService(
  workspaceRoot: string,
  spiritDataDir: string,
  includeWorkspace = true,
  options: Pick<
    McpServiceOptions,
    "extraConfigs" | "enableMcpApps" | "idleTimeoutMs" | "extensionTransports" | "logger"
  > = {},
  trust?: WorkspaceMcpTrustScope,
): McpService {
  return new McpService(workspaceRoot, includeWorkspace, {
    ...options,
    configSource: createMcpConfigSource(spiritDataDir, workspaceRoot, trust),
  });
}
