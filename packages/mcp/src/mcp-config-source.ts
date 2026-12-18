import { readFileSync } from "node:fs";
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
import { computeWorkspaceMcpContentHash, isWorkspaceMcpTrustedSync } from "./trust.js";

/** A temporary grant is valid only for this service and the exact configuration it approved. */
export interface WorkspaceMcpTrustScope {
  sessionId: string;
  contentHash(): string | undefined;
}

function readConfigRaw(filePath: string): { rawText: string; config: McpConfigFile } | undefined {
  try {
    const rawText = readFileSync(filePath, "utf8");
    return { rawText, config: parseMcpConfigFile(JSON.parse(rawText) as unknown) };
  } catch (error) {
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
  return readConfigRaw(filePath)?.config ?? { servers: {} };
}

function readTrustedWorkspaceConfig(
  spiritDataDir: string,
  workspaceRoot: string,
  trust?: WorkspaceMcpTrustScope,
): McpConfigFile {
  const loaded = readConfigRaw(mcpWorkspaceConfigPath(workspaceRoot));
  if (!loaded || Object.keys(loaded.config.servers).length === 0) {
    return { servers: {} };
  }
  // Fail-closed: workspace-declared MCP servers (.spirit/mcp.json) must be explicitly trusted
  // for their exact file content hash before they can be loaded or spawned.
  if (
    !(trust && trust.contentHash() === computeWorkspaceMcpContentHash(loaded.rawText)) &&
    !isWorkspaceMcpTrustedSync({
      spiritDataDir,
      workspaceRoot,
      rawText: loaded.rawText,
    })
  ) {
    return { servers: {} };
  }
  return loaded.config;
}

export function createMcpConfigSource(
  spiritDataDir: string,
  workspaceRoot: string,
  trust?: WorkspaceMcpTrustScope,
): McpConfigSource {
  return {
    scopeKey: trust
      ? `${path.resolve(spiritDataDir)}\0${trust.sessionId}`
      : path.resolve(spiritDataDir),
    read(includeWorkspace) {
      return {
        user: readConfig(mcpUserConfigPath(spiritDataDir)),
        workspace: includeWorkspace
          ? readTrustedWorkspaceConfig(spiritDataDir, workspaceRoot, trust)
          : { servers: {} },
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
