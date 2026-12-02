import {
  readAgentModeFromTransportConfig,
  type JsonObject,
  type JsonValue,
  type AgentMode,
} from "../ports.js";
import type { OpenResponsesTransportConfig } from "./responses-compat.js";
import type { LlmTransportKind } from "../llm-provider-shared.js";

type ApplyPatchTransportConfig = Omit<OpenResponsesTransportConfig, "transportKind"> & {
  transportKind?: LlmTransportKind;
};
type ApplyPatchConfig = Pick<
  ApplyPatchTransportConfig,
  "baseUrl" | "transportKind" | "model" | "sdk" | "options" | "agentMode"
>;

const LEGACY_FILE_TOOL_NAMES = new Set(["create_file", "edit_file", "delete_file"]);

export const APPLY_PATCH_HOST_TOOL_NAME = "apply_patch";

/** OpenAI-style apply_patch operation types. */
export type ApplyPatchOperationType = "create_file" | "update_file" | "delete_file";

export interface ApplyPatchOperation {
  type: ApplyPatchOperationType;
  path: string;
  diff?: string;
}

/** The endpoint declares apply_patch support via the `options.applyPatch` mechanism switch. */
function declaresApplyPatch(config: Pick<OpenResponsesTransportConfig, "options">): boolean {
  return config.options?.applyPatch === true;
}

export function shouldUseApplyPatchFileTools(
  config: ApplyPatchConfig,
  options?: { agentMode?: AgentMode },
): boolean {
  const agentMode = options?.agentMode ?? readAgentModeFromTransportConfig(config);
  if (agentMode === "ask") {
    return false;
  }

  if (
    config.transportKind !== undefined &&
    config.transportKind !== "open-responses" &&
    config.transportKind !== "openai-compatible"
  ) {
    return false;
  }

  return declaresApplyPatch(config);
}

export function filterLegacyHostFileToolDefinitions(
  definitions: readonly JsonValue[],
): JsonValue[] {
  return definitions.filter((definition) => {
    const name = readFunctionToolName(definition);
    return name === undefined || !LEGACY_FILE_TOOL_NAMES.has(name);
  });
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

/** Sandbox tool definition for `tools.apply_patch`. */
export function buildApplyPatchFunctionToolDefinition(): JsonObject {
  return {
    type: "function",
    function: {
      name: APPLY_PATCH_HOST_TOOL_NAME,
      description:
        "Apply a headerless V4A unified diff to create, update, or delete a file. " +
        "Pass operation.type, operation.path, and operation.diff as a string for create_file (prefix each line with '+') or update_file ('@@' hunks with ' ', '-', '+' line prefixes).",
      parameters: {
        type: "object",
        properties: {
          operation: APPLY_PATCH_OPERATION_SCHEMA,
        },
        required: ["operation"],
        additionalProperties: false,
      },
    },
  };
}

function readFunctionToolName(definition: JsonValue): string | undefined {
  if (typeof definition !== "object" || definition === null || Array.isArray(definition)) {
    return undefined;
  }

  const fn = definition.function;
  if (typeof fn !== "object" || fn === null || Array.isArray(fn)) {
    return undefined;
  }

  return typeof fn.name === "string" ? fn.name : undefined;
}
