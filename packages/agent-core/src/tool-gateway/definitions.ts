export const TOOL_CALL_TOOL_NAME = "tool_call";

export function isLazyToolGatewayToolName(name: string): boolean {
  return name === TOOL_CALL_TOOL_NAME;
}
