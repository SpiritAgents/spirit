import { createHash } from "node:crypto";

import { isJsonObject, isRecord } from "../json-guards.js";
import type { JsonValue } from "../ports.js";
import {
  grantedAccessKeysFromResult,
  type McpAccessCallContext,
  type McpToolAccess,
} from "./access.js";
import type { SdkMcpConnection } from "./client.js";
import { McpConfigError } from "./errors.js";
import type { ExtensionMcpServerOwnership } from "./spirit-ui.js";
import type { McpConfigFile, McpServerConfig, ResolvedMcpServerConfig } from "./types.js";

export interface McpToolRequest {
  [key: string]: JsonValue;
  kind: "mcpTool";
  name: string;
  server: string;
  displayName: string;
  toolName: string;
  arguments: JsonValue;
}

export function retainUnoverlaidExtensionOwnership(
  ownership: Record<string, ExtensionMcpServerOwnership> | undefined,
  extraServers: Record<string, McpServerConfig>,
  overlaidServers: Record<string, McpServerConfig>,
): Record<string, ExtensionMcpServerOwnership> {
  const retained: Record<string, ExtensionMcpServerOwnership> = {};
  for (const [name, entry] of Object.entries(ownership ?? {})) {
    if (name in extraServers && !(name in overlaidServers)) {
      retained[name] = entry;
    }
  }
  return retained;
}

export function mcpConfigDigest(config: McpConfigFile): string {
  return createHash("sha1").update(JSON.stringify(config)).digest("hex");
}

export function prepareAccessCall(
  serverName: string,
  access: McpToolAccess,
  args: Record<string, unknown>,
  context: McpAccessCallContext,
): { args: Record<string, unknown>; onSuccess?: (result: unknown) => void } {
  const { grant } = access;
  // Authorization looks up the original key, even if it doubles as a path argument.
  const key = grant?.kind === "resource" ? args[grant.argument] : undefined;
  if (context.resolvedPaths) {
    args = { ...args };
    for (const { argument } of access.paths) {
      const resolved = context.resolvedPaths[argument];
      if (resolved !== undefined) {
        args[argument] = resolved;
      }
    }
  }
  if (grant?.kind === "create") {
    return {
      args,
      onSuccess(result) {
        for (const created of grantedAccessKeysFromResult(result)) {
          context.grants.add(serverName, grant.scope, created);
        }
      },
    };
  }
  if (grant?.kind === "resource" && typeof key === "string" && key) {
    const grantResource = () => context.grants.add(serverName, grant.scope, key);
    const { resolution } = context;
    if (resolution && !resolution.skip && resolution.approvalToken) {
      // The server validates the preview token during tools/call. Until then a
      // concurrent caller sharing this session's grants still needs approval.
      return { args, onSuccess: grantResource };
    }
    grantResource();
  }
  return { args };
}

export function assertToolCapability(
  server: ResolvedMcpServerConfig,
  capabilities: SdkMcpConnection["serverCapabilities"],
): void {
  if (!server.capabilities.tools) {
    throw new McpConfigError(`MCP server ${server.name} does not have tools capability enabled`);
  }
  if (capabilities?.tools === undefined) {
    throw new McpConfigError(`MCP server ${server.name} does not support tools capability`);
  }
}

export function assertResourceCapability(
  server: ResolvedMcpServerConfig,
  capabilities: SdkMcpConnection["serverCapabilities"],
): void {
  if (!server.capabilities.resources) {
    throw new McpConfigError(
      `MCP server ${server.name} does not have resources capability enabled`,
    );
  }
  if (capabilities?.resources === undefined) {
    throw new McpConfigError(`MCP server ${server.name} does not support resources capability`);
  }
}

export function assertPromptCapability(
  server: ResolvedMcpServerConfig,
  capabilities: SdkMcpConnection["serverCapabilities"],
): void {
  if (!server.capabilities.prompts) {
    throw new McpConfigError(`MCP server ${server.name} does not have prompts capability enabled`);
  }
  if (capabilities?.prompts === undefined) {
    throw new McpConfigError(`MCP server ${server.name} does not support prompts capability`);
  }
}

export function parsePromptArguments(
  argsJson: string | undefined,
): Record<string, string> | undefined {
  if (!argsJson?.trim()) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(argsJson);
  } catch (error) {
    throw new McpConfigError("MCP prompt arguments must be valid JSON", {
      cause: error instanceof Error ? error : undefined,
    });
  }

  if (!isRecord(parsed)) {
    throw new McpConfigError("MCP prompt arguments must be a JSON object");
  }

  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    result[key] = stringifyPromptArgumentValue(value);
  }

  return result;
}

export function parseOptionalJsonValue(argsJson: string | undefined): JsonValue {
  if (!argsJson?.trim()) {
    return null;
  }

  try {
    return JSON.parse(argsJson) as JsonValue;
  } catch (error) {
    throw new McpConfigError("MCP tool arguments must be valid JSON", {
      cause: error instanceof Error ? error : undefined,
    });
  }
}

export function isMcpToolRequest(value: JsonValue): value is McpToolRequest {
  return (
    isJsonObject(value) &&
    value.kind === "mcpTool" &&
    typeof value.name === "string" &&
    typeof value.server === "string" &&
    typeof value.displayName === "string" &&
    typeof value.toolName === "string" &&
    "arguments" in value
  );
}

function stringifyPromptArgumentValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return String(value);
  }

  return JSON.stringify(value);
}
