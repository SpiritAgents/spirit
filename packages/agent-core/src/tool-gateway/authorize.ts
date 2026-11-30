import type { McpToolApprovalAnnotations } from "../mcp/types.js";
import type { AuthorizationDecision } from "../ports.js";
import { TOOL_CALL_TOOL_NAME, TOOL_DESCRIBE_TOOL_NAME } from "./definitions.js";
import { parseLazyToolGatewayArguments } from "./parse.js";
import { LAZY_TOOL_PROVIDER_MCP } from "./types.js";
import type { LazyToolCallRequest, LazyToolGatewayToolRequest } from "./types.js";

export type LazyToolGatewayApprovalLevel = "default" | "auto-approval" | "bypass-approval";

export function mcpToolCallSkipsApproval(
  annotations: McpToolApprovalAnnotations | undefined,
): boolean {
  return annotations?.readOnlyHint === true && annotations?.openWorldHint === false;
}

/** Display names an MCP server advertises for one of its tools. */
export interface McpToolDisplayTitles {
  serverTitle?: string;
  toolTitle?: string;
}

/** Runs `lookup` against the target of an MCP `tool_call`; undefined for any other request. */
export function lookupMcpToolCallTarget<T>(
  request: LazyToolGatewayToolRequest,
  lookup: (server: string, tool: string) => T | undefined,
): T | undefined {
  if (request.name !== TOOL_CALL_TOOL_NAME) {
    return undefined;
  }
  try {
    const parsed = parseLazyToolGatewayArguments(request.name, request.argumentsJson);
    if (parsed.provider !== LAZY_TOOL_PROVIDER_MCP) {
      return undefined;
    }
    return lookup(parsed.server, parsed.tool);
  } catch {
    return undefined;
  }
}

export function resolveMcpToolCallApprovalAnnotations(
  request: LazyToolGatewayToolRequest,
  lookup: (server: string, tool: string) => McpToolApprovalAnnotations | undefined,
): McpToolApprovalAnnotations | undefined {
  return lookupMcpToolCallTarget(request, lookup);
}

export function authorizeLazyToolGatewayRequest(
  request: LazyToolGatewayToolRequest,
  approvalLevel: LazyToolGatewayApprovalLevel,
  mcpAnnotations?: McpToolApprovalAnnotations,
  mcpDisplayTitles?: McpToolDisplayTitles,
): AuthorizationDecision {
  if (request.name === TOOL_DESCRIBE_TOOL_NAME) {
    return { kind: "allowed" };
  }

  if (request.name !== TOOL_CALL_TOOL_NAME) {
    return { kind: "allowed" };
  }

  if (approvalLevel === "bypass-approval") {
    return { kind: "allowed" };
  }

  const parsed = parseLazyToolGatewayArguments(
    request.name,
    request.argumentsJson,
  ) as LazyToolCallRequest;
  if (parsed.provider === LAZY_TOOL_PROVIDER_MCP && mcpToolCallSkipsApproval(mcpAnnotations)) {
    return { kind: "allowed" };
  }
  const isMcp = parsed.provider === LAZY_TOOL_PROVIDER_MCP;
  const serverTitle = isMcp ? mcpDisplayTitles?.serverTitle?.trim() : undefined;
  const toolTitle = isMcp ? mcpDisplayTitles?.toolTitle?.trim() : undefined;
  // There is no MCP permission domain in v1, so lazy-gateway approvals offer no "remember" target.
  return {
    kind: "need-approval",
    approval: {
      kind: "lazy_tool_call",
      provider: parsed.provider,
      server: parsed.server,
      tool: parsed.tool,
      ...(parsed.arguments !== undefined ? { arguments: parsed.arguments } : {}),
      ...(serverTitle ? { serverTitle } : {}),
      ...(toolTitle ? { toolTitle } : {}),
    },
  };
}
