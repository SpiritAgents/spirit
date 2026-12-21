import { existsSync, readFileSync, statSync, type BigIntStats } from "node:fs";
import path from "node:path";

import {
  findMcpServerNameConflict,
  parseMcpConfigFile,
  type McpConfigFile,
  type McpServerConfig,
} from "@spiritagent/agent-core";
import { serializeByPath, writeJsonAtomic } from "@spiritagent/config/atomic-file";
import { mcpUserConfigPath, mcpWorkspaceConfigPath } from "@spiritagent/config/data-paths";
import { invalidateMcpConfigSourceCache } from "./mcp-config-source.js";
import { matchesFreshStatCache, type StatCacheFingerprint } from "./stat-cache.js";

export type McpConfigScope = "user" | "workspace";

interface CachedConfigFileEntry extends StatCacheFingerprint {
  config: McpConfigFile;
}

const MAX_CONFIG_FILE_CACHE_ENTRIES = 128;
const configFileCache = new Map<string, CachedConfigFileEntry>();

function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

export function readMcpConfigFiles(input: { spiritDataDir: string; workspaceRoot: string }): {
  user: McpConfigFile;
  workspace: McpConfigFile;
  merged: McpConfigFile;
} {
  const user = loadMcpConfigFileAt(mcpUserConfigPath(input.spiritDataDir));
  const workspace = loadMcpConfigFileAt(mcpWorkspaceConfigPath(input.workspaceRoot));
  return { user, workspace, merged: { servers: { ...user.servers, ...workspace.servers } } };
}

export function loadMcpConfigFileAt(configPath: string): McpConfigFile {
  const resolvedPath = path.resolve(configPath);
  let stats: BigIntStats;
  try {
    stats = statSync(resolvedPath, { bigint: true });
  } catch (error) {
    if (isMissingPathError(error)) {
      configFileCache.delete(resolvedPath);
      return { servers: {} };
    }
    throw error;
  }

  const cached = configFileCache.get(resolvedPath);
  if (cached && matchesFreshStatCache(cached, stats)) {
    return structuredClone(cached.config);
  }

  try {
    const parsed = parseMcpConfigFile(JSON.parse(readFileSync(resolvedPath, "utf8")) as unknown);
    if (configFileCache.size >= MAX_CONFIG_FILE_CACHE_ENTRIES) {
      configFileCache.clear();
    }
    configFileCache.set(resolvedPath, {
      dev: stats.dev,
      ino: stats.ino,
      size: stats.size,
      mtimeNs: stats.mtimeNs,
      ctimeNs: stats.ctimeNs,
      config: structuredClone(parsed),
    });
    return parsed;
  } catch (error) {
    configFileCache.delete(resolvedPath);
    if (isMissingPathError(error)) {
      return { servers: {} };
    }
    throw error;
  }
}

export async function saveMcpConfigFileAt(
  configPath: string,
  config: McpConfigFile,
): Promise<void> {
  await writeJsonAtomic(configPath, config);
  configFileCache.delete(path.resolve(configPath));
  invalidateMcpConfigSourceCache(configPath);
}

export function mcpConfigPathForScope(input: {
  scope: McpConfigScope;
  spiritDataDir: string;
  workspaceRoot: string;
}): string {
  return input.scope === "workspace"
    ? mcpWorkspaceConfigPath(input.workspaceRoot)
    : mcpUserConfigPath(input.spiritDataDir);
}

export async function initializeMcpConfig(input: {
  scope: McpConfigScope;
  spiritDataDir: string;
  workspaceRoot: string;
  force?: boolean;
  config?: McpConfigFile;
}): Promise<string> {
  const configPath = mcpConfigPathForScope(input);
  return serializeByPath(configPath, async () => {
    if (existsSync(configPath) && input.force !== true) {
      throw new Error(`MCP config already exists: ${configPath}`);
    }
    await saveMcpConfigFileAt(configPath, input.config ?? { servers: {} });
    return configPath;
  });
}

export async function addMcpServer(input: {
  scope: McpConfigScope;
  spiritDataDir: string;
  workspaceRoot: string;
  name: string;
  config: McpServerConfig;
}): Promise<string> {
  const name = input.name.trim();
  if (!name) {
    throw new Error("MCP server name is required.");
  }
  const configPath = mcpConfigPathForScope(input);
  return serializeByPath(configPath, async () => {
    const user = loadMcpConfigFileAt(mcpUserConfigPath(input.spiritDataDir));
    const workspace = loadMcpConfigFileAt(mcpWorkspaceConfigPath(input.workspaceRoot));
    if (findMcpServerNameConflict(user, workspace, name)) {
      throw new Error(`MCP server already exists: ${name}`);
    }
    const config = input.scope === "workspace" ? workspace : user;
    config.servers[name] = input.config;
    await saveMcpConfigFileAt(configPath, config);
    return configPath;
  });
}

export async function deleteMcpServer(input: {
  scope: McpConfigScope;
  spiritDataDir: string;
  workspaceRoot: string;
  name: string;
}): Promise<void> {
  const configPath = mcpConfigPathForScope(input);
  await serializeByPath(configPath, async () => {
    const config = loadMcpConfigFileAt(configPath);
    if (!config.servers[input.name.trim()]) {
      throw new Error(`Unknown MCP server: ${input.name}`);
    }
    delete config.servers[input.name.trim()];
    await saveMcpConfigFileAt(configPath, config);
  });
}

export async function setMcpServerEnabled(input: {
  scope?: McpConfigScope;
  spiritDataDir: string;
  workspaceRoot: string;
  name: string;
  enabled: boolean;
}): Promise<string> {
  const scope =
    input.scope ??
    (loadMcpConfigFileAt(mcpUserConfigPath(input.spiritDataDir)).servers[input.name.trim()]
      ? "user"
      : "workspace");
  const configPath = mcpConfigPathForScope({ ...input, scope });
  return serializeByPath(configPath, async () => {
    const config = loadMcpConfigFileAt(configPath);
    const server = config.servers[input.name.trim()];
    if (!server) {
      throw new Error(`Unknown MCP server: ${input.name}`);
    }
    server.enabled = input.enabled;
    await saveMcpConfigFileAt(configPath, config);
    return configPath;
  });
}
