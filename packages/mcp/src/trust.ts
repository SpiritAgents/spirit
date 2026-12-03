import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  parseMcpConfigFile,
  type McpConfigFile,
  type McpServerConfig,
} from "@spiritagent/agent-core";
import { mcpWorkspaceConfigPath } from "@spiritagent/config/data-paths";
import {
  applyWorkspaceCapabilityTrustDecision,
  findPermanentWorkspaceCapabilityTrust,
  findPermanentWorkspaceCapabilityTrustSync,
  hasSessionCapabilityAllow,
  hasSessionCapabilityDeny,
  type WorkspaceCapabilityTrustDecision,
} from "@spiritagent/config/workspace-trust";

export interface WorkspaceMcpTrustListEntry {
  name: string;
  transport: string;
  detail: string;
  sourcePath: string;
}

/**
 * Hashes the exact raw bytes of `<workspaceRoot>/.spirit/mcp.json`, so any modification
 * to commands, args, env, URLs, or formatting invalidates prior trust and re-prompts.
 */
export function computeWorkspaceMcpContentHash(rawText: string): string {
  return createHash("sha256").update(rawText, "utf8").digest("hex");
}

function mcpTrustDisplayDetail(server: McpServerConfig): string {
  const transport = server.transport;
  switch (transport.type) {
    case "stdio": {
      const parts = [transport.command, ...(transport.args ?? [])].filter(
        (part) => typeof part === "string" && part.length > 0,
      );
      return parts.join(" ");
    }
    case "http":
      return transport.url;
    default:
      return transport.type;
  }
}

export function listWorkspaceMcpTrustEntries(
  workspaceRoot: string,
  config: McpConfigFile,
): WorkspaceMcpTrustListEntry[] {
  const sourcePath = mcpWorkspaceConfigPath(workspaceRoot);
  return Object.entries(config.servers).map(([name, server]) => ({
    name,
    transport: server.transport.type,
    detail: mcpTrustDisplayDetail(server),
    sourcePath,
  }));
}

export function isWorkspaceMcpTrustedSync(options: {
  spiritDataDir: string;
  workspaceRoot: string;
  rawText: string;
}): boolean {
  const workspaceRoot = options.workspaceRoot.trim();
  if (!workspaceRoot) {
    return false;
  }
  const contentHash = computeWorkspaceMcpContentHash(options.rawText);
  const permanent = findPermanentWorkspaceCapabilityTrustSync(
    options.spiritDataDir,
    "mcp",
    workspaceRoot,
  );
  if (permanent && permanent.contentHash === contentHash) {
    return true;
  }
  return hasSessionCapabilityAllow("mcp", workspaceRoot, contentHash);
}

export type WorkspaceMcpTrustGateResult =
  | { status: "noWorkspaceServers" }
  | { status: "allow"; contentHash: string; hashChanged: boolean }
  | { status: "denied" }
  | {
      status: "needsPrompt";
      mcp: {
        contentHash: string;
        hashChanged: boolean;
        items: WorkspaceMcpTrustListEntry[];
      };
    };

export async function applyWorkspaceMcpTrustDecision(options: {
  spiritDataDir: string;
  workspaceRoot: string;
  contentHash: string;
  decision: WorkspaceCapabilityTrustDecision;
}): Promise<"allow" | "deny"> {
  return applyWorkspaceCapabilityTrustDecision({ ...options, kind: "mcp" });
}

/**
 * Carries forward existing workspace MCP trust across a Spirit-initiated edit to
 * `.spirit/mcp.json`, so disabling/deleting/editing servers in an already-trusted workspace
 * does not silently unload remaining servers. Untrusted pre-existing files remain untrusted
 * unless `grantWhenUntrusted` is explicitly enabled (e.g. a brand-new file created by CLI).
 */
export async function syncWorkspaceMcpTrustAfterHostEdit(options: {
  spiritDataDir: string;
  workspaceRoot: string;
  beforeRawText: string | undefined;
  afterRawText: string | undefined;
  grantWhenUntrusted?: boolean;
}): Promise<boolean> {
  const workspaceRoot = options.workspaceRoot.trim();
  if (!workspaceRoot || options.afterRawText === undefined) {
    return false;
  }
  let parsed: McpConfigFile;
  try {
    parsed = parseMcpConfigFile(JSON.parse(options.afterRawText) as unknown);
  } catch {
    return false;
  }
  if (Object.keys(parsed.servers).length === 0) {
    return false;
  }

  const afterHash = computeWorkspaceMcpContentHash(options.afterRawText);
  const beforeHash =
    options.beforeRawText !== undefined
      ? computeWorkspaceMcpContentHash(options.beforeRawText)
      : undefined;
  const permanent =
    beforeHash !== undefined
      ? findPermanentWorkspaceCapabilityTrustSync(options.spiritDataDir, "mcp", workspaceRoot)
      : undefined;
  const wasPermanentlyTrusted = Boolean(permanent && permanent.contentHash === beforeHash);
  const wasSessionAllowed = Boolean(
    beforeHash !== undefined && hasSessionCapabilityAllow("mcp", workspaceRoot, beforeHash),
  );

  if (wasPermanentlyTrusted || options.grantWhenUntrusted === true) {
    await applyWorkspaceMcpTrustDecision({
      spiritDataDir: options.spiritDataDir,
      workspaceRoot,
      contentHash: afterHash,
      decision: "alwaysTrust",
    });
    return true;
  }
  if (wasSessionAllowed) {
    await applyWorkspaceMcpTrustDecision({
      spiritDataDir: options.spiritDataDir,
      workspaceRoot,
      contentHash: afterHash,
      decision: "allowOnce",
    });
    return true;
  }
  return false;
}

export function readWorkspaceMcpRawText(workspaceRoot: string): string | undefined {
  const filePath = mcpWorkspaceConfigPath(workspaceRoot);
  try {
    return readFileSync(filePath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    return undefined;
  }
}

export async function evaluateWorkspaceMcpTrustGate(options: {
  spiritDataDir: string;
  workspaceRoot: string | undefined;
}): Promise<WorkspaceMcpTrustGateResult> {
  const workspaceRoot = options.workspaceRoot?.trim();
  if (!workspaceRoot) {
    return { status: "noWorkspaceServers" };
  }
  const rawText = readWorkspaceMcpRawText(workspaceRoot);
  if (rawText === undefined) {
    return { status: "noWorkspaceServers" };
  }
  let parsed: McpConfigFile;
  try {
    parsed = parseMcpConfigFile(JSON.parse(rawText) as unknown);
  } catch {
    return { status: "noWorkspaceServers" };
  }
  const items = listWorkspaceMcpTrustEntries(workspaceRoot, parsed);
  if (items.length === 0) {
    return { status: "noWorkspaceServers" };
  }

  const contentHash = computeWorkspaceMcpContentHash(rawText);
  const permanent = await findPermanentWorkspaceCapabilityTrust(
    options.spiritDataDir,
    "mcp",
    workspaceRoot,
  );
  const hashChanged = Boolean(permanent && permanent.contentHash !== contentHash);

  if (permanent && permanent.contentHash === contentHash) {
    return { status: "allow", contentHash, hashChanged: false };
  }
  if (hasSessionCapabilityAllow("mcp", workspaceRoot, contentHash)) {
    return { status: "allow", contentHash, hashChanged };
  }
  if (hasSessionCapabilityDeny("mcp", workspaceRoot, contentHash)) {
    return { status: "denied" };
  }

  return {
    status: "needsPrompt",
    mcp: {
      contentHash,
      hashChanged,
      items,
    },
  };
}
