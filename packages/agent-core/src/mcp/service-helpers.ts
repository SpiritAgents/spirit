import { createHash } from "node:crypto";

import { isJsonObject, isRecord } from "../json-guards.js";
import type { JsonValue } from "../ports.js";
import type { McpAccessCallContext, McpToolAccess } from "./access.js";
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

/**
 * Reaching execution means the call was authorized (granted, approved, or bypassed), so an
 * argument-keyed resource becomes granted; path arguments take their authorized canonical form.
 */
export function applyAccessBeforeCall(
  serverName: string,
  access: McpToolAccess,
  args: Record<string, unknown>,
  context: McpAccessCallContext,
): Record<string, unknown> {
  if (access.grant?.kind === "resource") {
    const key = args[access.grant.argument];
    if (typeof key === "string" && key) {
      context.grants.add(serverName, access.grant.scope, key);
    }
  }
  if (!context.resolvedPaths) {
    return args;
  }
  const next = { ...args };
  for (const { argument } of access.paths) {
    const resolved = context.resolvedPaths[argument];
    if (resolved !== undefined) {
      next[argument] = resolved;
    }
  }
  return next;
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
