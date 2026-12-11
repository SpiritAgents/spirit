import type { JsonObject } from "./ports.js";

/**
 * Neutral JSON-Schema tool definition used throughout agent-core.
 * Wire-format conversion happens only inside provider presets/transports.
 */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonObject;
}

export function createToolDefinition(
  name: string,
  description: string,
  inputSchema: JsonObject,
): ToolDefinition {
  return {
    name,
    description,
    inputSchema,
  };
}
