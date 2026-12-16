import type { AgentMode, JsonObject } from "./ports.js";
import { createToolDefinition, type ToolDefinition } from "./tool-definition.js";

const STANDARD_FILE_TOOL_NAMES = new Set(["create_file", "edit_file", "delete_file"]);

export const APPLY_PATCH_HOST_TOOL_NAME = "apply_patch";

export interface ApplyPatchEligibilityInput {
  applyPatch?: boolean;
  agentMode?: AgentMode;
}

export function shouldUseApplyPatchFileTools(
  input: ApplyPatchEligibilityInput | undefined,
  options?: { agentMode?: AgentMode },
): boolean {
  const agentMode = options?.agentMode ?? input?.agentMode ?? "agent";
  if (agentMode === "ask") {
    return false;
  }

  return input?.applyPatch === true;
}

export function filterStandardHostFileToolDefinitions(
  definitions: readonly ToolDefinition[],
): ToolDefinition[] {
  return definitions.filter((definition) => !STANDARD_FILE_TOOL_NAMES.has(definition.name));
}

const APPLY_PATCH_OPERATION_SCHEMA: JsonObject = {
  type: "object",
  properties: {
    type: {
      type: "string",
      enum: ["create_file", "update_file", "delete_file"],
      description: "Patch operation kind.",
    },
    path: {
      type: "string",
      description: "Workspace-relative or absolute file path to create, update, or delete.",
    },
    diff: {
      type: "string",
      description: "Headerless V4A unified diff string (required for create_file and update_file).",
    },
  },
  required: ["type", "path"],
  additionalProperties: false,
};

/** Code Mode tool definition for `tools.apply_patch`. */
export function buildApplyPatchToolDefinition(): ToolDefinition {
  return createToolDefinition(
    APPLY_PATCH_HOST_TOOL_NAME,
    "Apply a headerless V4A unified diff to create, update, or delete a file. " +
      "Pass operation.type, operation.path, and operation.diff as a string for create_file (prefix each line with '+') or update_file ('@@' hunks with ' ', '-', '+' line prefixes).",
    {
      type: "object",
      properties: {
        operation: APPLY_PATCH_OPERATION_SCHEMA,
      },
      required: ["operation"],
      additionalProperties: false,
    },
  );
}
