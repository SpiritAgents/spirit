import type { JsonValue } from "../ports.js";

export const LAZY_TOOL_PROVIDER_MCP = "mcp";
export const LAZY_TOOL_PROVIDER_BUILT_IN = "built-in";
export const LAZY_BUILT_IN_SERVER_SPIRIT = "spirit";

export interface BuiltInLazyToolIndexEntry {
  server: string;
  toolName: string;
  description: string;
  inputSchema: JsonValue;
}

export interface BuiltInLazyToolGatewayBackend {
  call(request: LazyToolCallRequest): Promise<JsonValue>;
}

export interface LazyToolCallRequest {
  provider: string;
  server: string;
  tool: string;
  arguments?: JsonValue;
}

export interface LazyToolGatewayBackend {
  call(request: LazyToolCallRequest): Promise<JsonValue>;
}

export interface LazyToolGatewayToolRequest {
  [key: string]: JsonValue;
  kind: "lazyToolGateway";
  name: string;
  argumentsJson: string;
  /** Resolved by Spirit from the owned MCP server's tools/list declaration. */
  mcpToolCard?: import("../mcp/tool-card.js").McpToolCardSummary;
}
