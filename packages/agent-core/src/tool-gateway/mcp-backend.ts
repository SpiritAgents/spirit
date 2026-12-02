import { McpConfigError } from "../mcp/errors.js";
import type { McpCallToolOptions, McpService } from "../mcp/service.js";
import type { JsonValue } from "../ports.js";
import { TOOL_CALL_TOOL_NAME } from "./definitions.js";
import { parseLazyToolGatewayArguments } from "./parse.js";
import type { LazyToolGatewayBackend, LazyToolGatewayToolRequest } from "./types.js";

export function createMcpLazyToolGatewayBackend(
  mcpService: McpService,
  options?: McpCallToolOptions,
): LazyToolGatewayBackend {
  return {
    call: async (request) => {
      const argsJson =
        request.arguments === undefined ? undefined : JSON.stringify(request.arguments);
      const mcpRequest = await mcpService.createToolRequest(request.server, request.tool, argsJson);
      return mcpService.callToolRequest(mcpRequest, options);
    },
  };
}

export async function executeLazyToolGatewayCall(
  toolName: string,
  argumentsJson: string,
  backend: LazyToolGatewayBackend,
): Promise<string> {
  if (toolName !== TOOL_CALL_TOOL_NAME) {
    throw new McpConfigError(`Unknown lazy tool gateway name: ${toolName}`);
  }

  const callRequest = parseLazyToolGatewayArguments(toolName, argumentsJson);
  const result = await backend.call(callRequest);
  return JSON.stringify(result, null, 2);
}

export function isLazyToolGatewayToolRequest(
  value: JsonValue,
): value is LazyToolGatewayToolRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    value.kind === "lazyToolGateway" &&
    typeof value.name === "string" &&
    typeof value.argumentsJson === "string"
  );
}
