import { McpConfigError } from "../mcp/errors.js";
import type {
  BuiltInLazyToolGatewayBackend,
  BuiltInLazyToolIndexEntry,
  LazyToolCallRequest,
} from "./types.js";

export function createBuiltInLazyToolGatewayBackendWithCall(
  _indexEntries: readonly BuiltInLazyToolIndexEntry[],
  call: BuiltInLazyToolGatewayBackend["call"],
): BuiltInLazyToolGatewayBackend {
  return {
    call,
  };
}

export function parseBuiltInLazyToolCallArguments(
  request: LazyToolCallRequest,
): Record<string, unknown> {
  const argsValue = request.arguments;
  if (argsValue === undefined) {
    return {};
  }
  if (typeof argsValue !== "object" || argsValue === null || Array.isArray(argsValue)) {
    throw new McpConfigError("tool_call arguments must be a JSON object when provided");
  }
  return argsValue as Record<string, unknown>;
}
