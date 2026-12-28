import path from "node:path";

import {
  normalizeCapabilityToggles,
  normalizeMcpServerConfig,
  type McpExtraConfigProvider,
  type McpServerConfig,
  type McpService,
} from "@spiritagent/agent-core";
import {
  addMcpServer,
  deleteMcpServer,
  loadMcpConfigFileAt,
  mcpConfigPathForScope,
  readMcpConfigFiles,
} from "@spiritagent/mcp/config-files";
import { createHostMcpService } from "@spiritagent/mcp/mcp-config-source";
export {
  readWorkspaceMcpRawText,
  syncWorkspaceMcpTrustAfterHostEdit,
} from "@spiritagent/mcp/trust";

import i18n from "@spiritagent/i18n/host";
import type {
  AddMcpServerRequest,
  DeleteMcpServerRequest,
  DesktopMcpScope,
  DesktopMcpServerInspection,
  DesktopMcpServerListItem,
  DesktopSnapshot,
} from "@spiritagent/api/types";
import { spiritDataDir, type DesktopWorkspaceBinding } from "./storage.js";

const MCP_DEFAULT_TIMEOUT_MS = 20_000;

type DesktopMcpMetadataKind = "env" | "header";

export function emptyMcpStatusSnapshot(): DesktopSnapshot["mcpStatus"] {
  return {
    revision: 0,
    state: "idle",
    configuredServers: 0,
    loadedServers: 0,
    cachedTools: 0,
  };
}

function mapServerListItem(
  name: string,
  server: McpServerConfig,
  scope: DesktopMcpScope,
): DesktopMcpServerListItem {
  const normalized = normalizeMcpServerConfig(name, server);
  return {
    name: normalized.name,
    enabled: normalized.enabled,
    scope,
  };
}

/**
 * Lists configured MCP servers from the user (and, when project-bound, workspace) MCP config
 * files. Malformed or unreadable config files throw rather than silently returning an empty list.
 */
export function listDesktopMcpServersFromDisk(
  workspaceRoot: string,
  workspaceBinding: DesktopWorkspaceBinding = "project",
): DesktopMcpServerListItem[] {
  const dataDir = spiritDataDir();
  if (workspaceBinding === "none") {
    const userConfig = loadMcpConfigFileAt(
      mcpConfigPathForScope({ scope: "user", spiritDataDir: dataDir, workspaceRoot }),
    );
    return Object.entries(userConfig.servers).map(([name, server]) =>
      mapServerListItem(name, server, "user"),
    );
  }

  const { user, workspace } = readMcpConfigFiles({ spiritDataDir: dataDir, workspaceRoot });
  return [
    ...Object.entries(user.servers).map(([name, server]) =>
      mapServerListItem(name, server, "user"),
    ),
    ...Object.entries(workspace.servers).map(([name, server]) =>
      mapServerListItem(name, server, "workspace"),
    ),
  ];
}

export function buildMcpServerConfigFromRequest(request: AddMcpServerRequest): McpServerConfig {
  const name = request.name.trim();
  const capabilities = normalizeCapabilityToggles(request.capabilities);
  const metadata = parseDesktopMcpMetadata(
    request.metadata ?? "",
    request.transportType === "http" ? "header" : "env",
  );

  if (request.transportType === "http") {
    const endpoint = request.endpoint.trim();
    if (!endpoint) {
      throw new Error(i18n.t("error.httpEndpointRequired"));
    }

    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      throw new Error(i18n.t("error.httpEndpointInvalidUrl"));
    }
    if (!url.protocol || !url.host) {
      throw new Error(i18n.t("error.httpEndpointMissingSchemeHost"));
    }

    return {
      displayName: name,
      enabled: true,
      capabilities,
      transport: {
        type: "http",
        url: url.toString(),
        ...(Object.keys(metadata).length > 0 ? { headers: metadata } : {}),
        timeoutMs: MCP_DEFAULT_TIMEOUT_MS,
      },
    };
  }

  const tokens = splitDesktopCommandLine(request.endpoint.trim());
  const [command, ...args] = tokens;
  if (!command) {
    throw new Error(i18n.t("error.commandRequired"));
  }

  return {
    displayName: name,
    enabled: true,
    capabilities,
    transport: {
      type: "stdio",
      command,
      ...(args.length > 0 ? { args } : {}),
      ...(Object.keys(metadata).length > 0 ? { env: metadata } : {}),
      timeoutMs: MCP_DEFAULT_TIMEOUT_MS,
    },
  };
}

function parseDesktopMcpMetadata(
  input: string,
  kind: DesktopMcpMetadataKind,
): Record<string, string> {
  const trimmed = input.trim();
  if (!trimmed) {
    return {};
  }

  const result: Record<string, string> = {};
  for (const item of trimmed.split(";")) {
    const pair = item.trim();
    if (!pair) {
      continue;
    }

    const parsed =
      kind === "env"
        ? pair.split(/=(.*)/su, 2)
        : pair.includes(":")
          ? pair.split(/:(.*)/su, 2)
          : pair.split(/=(.*)/su, 2);

    if (parsed.length < 2) {
      throw new Error(
        kind === "env" ? i18n.t("error.envFormatInvalid") : i18n.t("error.headerFormatInvalid"),
      );
    }

    const key = parsed[0]?.trim() ?? "";
    if (!key) {
      throw new Error(
        kind === "env" ? i18n.t("error.envKeyRequired") : i18n.t("error.headerKeyRequired"),
      );
    }

    result[key] = (parsed[1] ?? "").trim();
  }

  return result;
}

// Preserve Windows and UNC paths. Only a matching quote can be escaped inside a quoted argument.
function splitDesktopCommandLine(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | undefined;

  for (let index = 0; index < input.length; index += 1) {
    const ch = input[index]!;
    if (quote) {
      if (ch === "\\" && input[index + 1] === quote) {
        current += quote;
        index += 1;
        continue;
      }
      if (ch === quote) {
        quote = undefined;
        continue;
      }
      current += ch;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (quote) {
    throw new Error(i18n.t("error.unclosedQuote"));
  }
  if (current) {
    tokens.push(current);
  }
  return tokens;
}

function mcpServiceKey(workspaceRoot: string, workspaceBinding: DesktopWorkspaceBinding): string {
  return `${path.resolve(workspaceRoot)}|${workspaceBinding}`;
}

/** The service of a workspace if something started it already. */
export function loadedMcpServiceForWorkspace(
  cache: ReadonlyMap<string, McpService>,
  workspaceRoot: string,
  workspaceBinding: DesktopWorkspaceBinding,
): McpService | undefined {
  return cache.get(mcpServiceKey(workspaceRoot, workspaceBinding));
}

export function sharedMcpServiceForWorkspace(
  cache: Map<string, McpService>,
  workspaceRoot: string,
  workspaceBinding: DesktopWorkspaceBinding = "project",
  extraConfigs?: McpExtraConfigProvider,
  options?: { autoBackgroundRefresh?: boolean },
): McpService {
  const key = mcpServiceKey(workspaceRoot, workspaceBinding);
  let service = cache.get(key);
  if (!service) {
    service = createHostMcpService(
      path.resolve(workspaceRoot),
      spiritDataDir(),
      workspaceBinding === "project",
      {
        ...(extraConfigs ? { extraConfigs } : {}),
        enableMcpApps: true,
      },
    );
    if (options?.autoBackgroundRefresh !== false) {
      service.startBackgroundRefreshInBackground(false);
    }
    cache.set(key, service);
  }
  return service;
}

export async function refreshMcpServices(services: Iterable<McpService>): Promise<void> {
  await Promise.all(
    [...services].map(async (service) => {
      await service.refreshConfig();
      service.startBackgroundRefreshInBackground(true);
    }),
  );
}

/**
 * Counterpart of LSP's disposeLspServicesExcept: shrinks the MCP directory cache on workspace switch
 * and disposes any pooled MCP client connections for evicted workspaces.
 */
export function disposeMcpServicesExcept(
  cache: Map<string, McpService>,
  keepWorkspaceRoots: readonly string[],
): void {
  const keepPrefixes = keepWorkspaceRoots.map((root) => `${path.resolve(root)}|`);
  for (const [key, service] of cache.entries()) {
    if (keepPrefixes.some((prefix) => key.startsWith(prefix))) {
      continue;
    }
    cache.delete(key);
    void service.dispose();
  }
}

export async function disposeAllMcpServices(cache: Map<string, McpService>): Promise<void> {
  const services = [...cache.values()];
  cache.clear();
  await Promise.all(services.map((service) => service.dispose()));
}

export async function addDesktopMcpServer(input: {
  request: AddMcpServerRequest;
  workspaceRoot: string;
  workspaceBinding: DesktopWorkspaceBinding;
}): Promise<{ scope: AddMcpServerRequest["scope"] }> {
  const name = input.request.name.trim();
  if (!name) {
    throw new Error(i18n.t("error.mcpNameRequired"));
  }
  if (/\s/u.test(name)) {
    throw new Error(i18n.t("error.mcpNameWhitespace"));
  }

  const endpoint = input.request.endpoint.trim();
  if (!endpoint) {
    throw new Error(
      input.request.transportType === "http"
        ? i18n.t("error.urlRequired")
        : i18n.t("error.commandRequired"),
    );
  }

  const scope = input.request.scope ?? "workspace";
  if (scope === "workspace" && input.workspaceBinding === "none") {
    throw new Error(
      "Workspace-scoped MCP servers are unavailable when workspace binding is disabled.",
    );
  }
  const serverConfig = buildMcpServerConfigFromRequest({ ...input.request, scope });
  try {
    await addMcpServer({
      scope,
      spiritDataDir: spiritDataDir(),
      workspaceRoot: input.workspaceRoot,
      name,
      config: serverConfig,
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("MCP server already exists:")) {
      throw new Error(i18n.t("error.mcpExists", { name }), { cause: error });
    }
    throw error;
  }
  return { scope };
}

export async function deleteDesktopMcpServer(input: {
  request: DeleteMcpServerRequest;
  workspaceRoot: string;
}): Promise<{ scope: DeleteMcpServerRequest["scope"] }> {
  const name = input.request.name.trim();
  if (!name) {
    throw new Error(i18n.t("error.mcpNameRequired"));
  }

  const scope = input.request.scope ?? "user";
  try {
    await deleteMcpServer({
      scope,
      spiritDataDir: spiritDataDir(),
      workspaceRoot: input.workspaceRoot,
      name,
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Unknown MCP server:")) {
      throw new Error(i18n.t("error.mcpNotFound", { name }), { cause: error });
    }
    throw error;
  }
  return { scope };
}

export async function inspectDesktopMcpServer(input: {
  name: string;
  inspect: (name: string) => Promise<unknown>;
}): Promise<DesktopMcpServerInspection> {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error(i18n.t("error.mcpNameRequired"));
  }

  const inspection = (await input.inspect(trimmedName)) as Record<string, unknown>;
  const serverTitle =
    typeof inspection.serverTitle === "string" ? inspection.serverTitle.trim() : "";
  return {
    name: typeof inspection.name === "string" ? inspection.name : trimmedName,
    displayName: typeof inspection.displayName === "string" ? inspection.displayName : trimmedName,
    ...(serverTitle ? { serverTitle } : {}),
    supportsTools: inspection.supportsTools === true,
    supportsResources: inspection.supportsResources === true,
    supportsPrompts: inspection.supportsPrompts === true,
    toolsCount: typeof inspection.toolsCount === "number" ? inspection.toolsCount : 0,
    resourcesCount: typeof inspection.resourcesCount === "number" ? inspection.resourcesCount : 0,
    promptsCount: typeof inspection.promptsCount === "number" ? inspection.promptsCount : 0,
  };
}
