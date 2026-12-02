import {
  allocateUniqueToolJsPath,
  buildExecuteToolDescription,
  type CodeModeToolAnnotations,
  type CodeModeToolDescriptor,
} from "@spiritagent/code-mode";

import {
  buildBackgroundOptionsSchema,
  parseBackgroundOptions,
  type BackgroundOptions,
} from "./background-tasks.js";
import { EXECUTE_TOOL_NAME } from "./code-mode-config.js";
import type { McpToolIndexEntry } from "./mcp/types.js";
import type { JsonObject, JsonValue } from "./ports.js";
import type { BuiltInLazyToolIndexEntry } from "./tool-gateway/types.js";

export interface ExecuteToolRequest {
  name: typeof EXECUTE_TOOL_NAME;
  code: string;
  background?: BackgroundOptions;
}

const EXCLUDED_FROM_CODE_MODE_SANDBOX = new Set<string>([EXECUTE_TOOL_NAME]);

export const DEFAULT_CODE_MODE_RESERVED_ROOT_KEYS: ReadonlySet<string> = new Set([
  "read_file",
  "create_file",
  "edit_file",
  "delete_file",
  "apply_patch",
  "ls",
  "glob",
  "grep",
  "shell",
  "subagent",
  "ask_questions",
  "web_fetch",
  "fetch_mcp_resource",
  "create_plan",
  "todo_list",
  "todo_write",
  "delay",
  "stop_task",
  "finish_task",
  "generate_image",
  "generate_video",
  "get_diagnostics",
  "dream_list",
  "dream_read",
  "dream_record",
  "dream_update",
  "dream_delete",
]);

export function isExecuteToolRequest(value: unknown): value is ExecuteToolRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return record.name === EXECUTE_TOOL_NAME && typeof record.code === "string";
}

export function parseExecuteToolRequest(argumentsJson: string): ExecuteToolRequest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson);
  } catch (error) {
    throw new Error(
      `Invalid execute arguments JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("execute arguments must be a JSON object.");
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.code !== "string" || !record.code.trim()) {
    throw new Error("execute requires a non-empty string `code` parameter.");
  }
  const background = parseBackgroundOptions(record.background);
  return {
    name: EXECUTE_TOOL_NAME,
    code: record.code,
    ...(background !== undefined ? { background } : {}),
  };
}

export function parseCodeModeLazyCanonicalName(
  canonicalName: string,
): { provider: "mcp" | "built-in"; server: string; tool: string } | undefined {
  const mcpPrefix = "mcp:";
  const builtInPrefix = "built-in:";
  let provider: "mcp" | "built-in";
  let rest: string;
  if (canonicalName.startsWith(mcpPrefix)) {
    provider = "mcp";
    rest = canonicalName.slice(mcpPrefix.length);
  } else if (canonicalName.startsWith(builtInPrefix)) {
    provider = "built-in";
    rest = canonicalName.slice(builtInPrefix.length);
  } else {
    return undefined;
  }
  const slashIndex = rest.indexOf("/");
  if (slashIndex <= 0 || slashIndex >= rest.length - 1) {
    return undefined;
  }
  return {
    provider,
    server: rest.slice(0, slashIndex),
    tool: rest.slice(slashIndex + 1),
  };
}

const BUILTIN_TOOL_OUTPUT_SCHEMAS: Record<string, Record<string, unknown>> = {
  shell: {
    type: "object",
    required: ["terminal", "workspace", "command", "exitCode", "output"],
    properties: {
      terminal: { type: "string" },
      workspace: { type: "string" },
      command: { type: "string" },
      exitCode: { anyOf: [{ type: "number" }, { type: "null" }] },
      output: { type: "string" },
      truncated: { type: "boolean" },
      outputPath: { type: "string" },
    },
  },
  read_file: {
    oneOf: [
      {
        type: "object",
        required: ["kind", "path", "startLine", "endLine", "totalLines", "truncated", "content"],
        properties: {
          kind: { const: "text" },
          path: { type: "string" },
          startLine: { type: "number" },
          endLine: { type: "number" },
          totalLines: { type: "number" },
          truncated: { type: "boolean" },
          content: { type: "string" },
        },
      },
      {
        type: "object",
        required: ["kind", "path", "mimeType", "attached", "note"],
        properties: {
          kind: { enum: ["image", "video"] },
          path: { type: "string" },
          mimeType: { type: "string" },
          attached: { type: "boolean" },
          note: { type: "string" },
        },
      },
    ],
  },
  ls: {
    type: "object",
    required: ["path", "directories", "files", "skippedDirs", "skippedSymlinks"],
    properties: {
      path: { type: "string" },
      directories: { type: "array", items: { type: "string" } },
      files: { type: "array", items: { type: "string" } },
      skippedDirs: { type: "number" },
      skippedSymlinks: { type: "number" },
    },
  },
  glob: {
    type: "object",
    required: ["pattern", "matches", "count"],
    properties: {
      pattern: { type: "string" },
      matches: { type: "array", items: { type: "string" } },
      count: { type: "number" },
    },
  },
  grep: {
    oneOf: [
      {
        type: "object",
        required: ["mode", "matches", "totalMatches", "offset", "truncated"],
        properties: {
          mode: { const: "content" },
          matches: {
            type: "array",
            items: {
              type: "object",
              required: ["file", "text", "kind"],
              properties: {
                file: { type: "string" },
                line: { type: "number" },
                text: { type: "string" },
                kind: { enum: ["match", "context"] },
              },
            },
          },
          totalMatches: { type: "number" },
          offset: { type: "number" },
          truncated: { type: "boolean" },
          nextOffset: { type: "number" },
          internalLimitHit: { type: "boolean" },
        },
      },
      {
        type: "object",
        required: ["mode", "files", "totalFiles", "offset", "truncated"],
        properties: {
          mode: { const: "files_with_matches" },
          files: { type: "array", items: { type: "string" } },
          totalFiles: { type: "number" },
          offset: { type: "number" },
          truncated: { type: "boolean" },
          nextOffset: { type: "number" },
          internalLimitHit: { type: "boolean" },
        },
      },
      {
        type: "object",
        required: ["mode", "counts", "totalFiles", "offset", "truncated"],
        properties: {
          mode: { const: "count_matches" },
          counts: {
            type: "array",
            items: {
              type: "object",
              required: ["file", "count"],
              properties: {
                file: { type: "string" },
                count: { type: "number" },
              },
            },
          },
          totalFiles: { type: "number" },
          offset: { type: "number" },
          truncated: { type: "boolean" },
          nextOffset: { type: "number" },
          internalLimitHit: { type: "boolean" },
        },
      },
    ],
  },
  create_file: {
    type: "object",
    required: ["action", "path", "chars"],
    properties: {
      action: { const: "create_file" },
      path: { type: "string" },
      chars: { type: "number" },
      diagnostics: { type: "object" },
      diagnosticsPending: { type: "boolean" },
    },
  },
  edit_file: {
    type: "object",
    required: ["action", "path", "replacedOnce", "oldChars", "newChars"],
    properties: {
      action: { const: "edit_file" },
      path: { type: "string" },
      replacedOnce: { type: "boolean" },
      matchMode: { type: "string" },
      oldChars: { type: "number" },
      newChars: { type: "number" },
      diagnostics: { type: "object" },
      diagnosticsPending: { type: "boolean" },
    },
  },
  delete_file: {
    type: "object",
    required: ["action", "path"],
    properties: {
      action: { const: "delete_file" },
      path: { type: "string" },
      diagnostics: { type: "object" },
      diagnosticsPending: { type: "boolean" },
    },
  },
  apply_patch: {
    oneOf: [
      {
        type: "object",
        required: ["action", "path", "chars"],
        properties: {
          action: { const: "create_file" },
          path: { type: "string" },
          chars: { type: "number" },
          diagnostics: { type: "object" },
          diagnosticsPending: { type: "boolean" },
        },
      },
      {
        type: "object",
        required: ["action", "operation", "path", "oldChars", "newChars"],
        properties: {
          action: { const: "apply_patch" },
          operation: { const: "update_file" },
          path: { type: "string" },
          oldChars: { type: "number" },
          newChars: { type: "number" },
          diagnostics: { type: "object" },
          diagnosticsPending: { type: "boolean" },
        },
      },
      {
        type: "object",
        required: ["action", "path"],
        properties: {
          action: { const: "delete_file" },
          path: { type: "string" },
          diagnostics: { type: "object" },
          diagnosticsPending: { type: "boolean" },
        },
      },
    ],
  },
  create_plan: {
    type: "object",
    required: ["action", "path", "chars"],
    properties: {
      action: { const: "create_plan" },
      path: { type: "string" },
      chars: { type: "number" },
    },
  },
  web_fetch: {
    oneOf: [
      {
        type: "object",
        required: [
          "kind",
          "url",
          "finalUrl",
          "status",
          "contentType",
          "extraction",
          "contentBytes",
          "truncated",
          "content",
          "links",
        ],
        properties: {
          kind: { const: "page" },
          url: { type: "string" },
          finalUrl: { type: "string" },
          status: { type: "number" },
          contentType: { type: "string" },
          userAgent: { type: "string" },
          extraction: { type: "string" },
          title: { type: "string" },
          siteName: { type: "string" },
          excerpt: { type: "string" },
          jsonKeys: { type: "string" },
          contentBytes: { type: "number" },
          truncated: { type: "boolean" },
          linksTruncated: { type: "boolean" },
          content: { type: "string" },
          links: {
            type: "array",
            items: {
              type: "object",
              required: ["text", "url"],
              properties: {
                text: { type: "string" },
                url: { type: "string" },
              },
            },
          },
        },
      },
      {
        type: "object",
        required: [
          "kind",
          "url",
          "finalUrl",
          "status",
          "contentType",
          "path",
          "mimeType",
          "attached",
        ],
        properties: {
          kind: { const: "image" },
          url: { type: "string" },
          finalUrl: { type: "string" },
          status: { type: "number" },
          contentType: { type: "string" },
          path: { type: "string" },
          mimeType: { type: "string" },
          attached: { type: "boolean" },
          note: { type: "string" },
        },
      },
    ],
  },
  delay: {
    type: "object",
    required: ["elapsed_seconds"],
    properties: {
      elapsed_seconds: { type: "number" },
      task_id: { type: "string" },
      status: { type: "string" },
      output_path: { type: "string" },
    },
  },
  stop_task: {
    type: "object",
    required: ["task_id", "status", "elapsed_seconds", "output_path"],
    properties: {
      task_id: { type: "string" },
      status: { type: "string" },
      elapsed_seconds: { type: "number" },
      output_path: { type: "string" },
    },
  },
};

export function buildCodeModeToolDescriptors(input: {
  nonLazyFunctionDefinitions: readonly JsonValue[];
  outputSchemas?: ReadonlyMap<string, Record<string, unknown>>;
  mcpToolIndex?: readonly McpToolIndexEntry[];
  builtInLazyTools?: readonly BuiltInLazyToolIndexEntry[];
}): CodeModeToolDescriptor[] {
  const descriptors: CodeModeToolDescriptor[] = [];
  const seenCanonical = new Set<string>();
  const usedPaths = new Set<string>();
  const reservedRootKeys = new Set<string>();

  for (const definition of input.nonLazyFunctionDefinitions) {
    const extracted = extractOpenAiFunctionTool(definition);
    if (!extracted) continue;
    if (EXCLUDED_FROM_CODE_MODE_SANDBOX.has(extracted.name)) continue;
    if (seenCanonical.has(extracted.name)) continue;
    seenCanonical.add(extracted.name);

    const { jsPath, toolIdent, collided } = allocateUniqueToolJsPath(
      undefined,
      extracted.name,
      usedPaths,
    );
    reservedRootKeys.add(toolIdent);
    const outputSchema =
      input.outputSchemas?.get(extracted.name) ?? BUILTIN_TOOL_OUTPUT_SCHEMAS[extracted.name];
    descriptors.push({
      canonicalName: extracted.name,
      toolName: extracted.name,
      jsPath,
      ...(!collided && toolIdent !== extracted.name ? { rawAlias: extracted.name } : {}),
      description: extracted.description,
      inputSchema: extracted.parameters,
      ...(outputSchema ? { outputSchema } : {}),
      lazy: false,
    });
  }

  for (const entry of input.mcpToolIndex ?? []) {
    if (entry.ui?.appOnly === true) continue;
    const canonicalName = `mcp:${entry.server}/${entry.toolName}`;
    if (seenCanonical.has(canonicalName)) continue;
    seenCanonical.add(canonicalName);

    const { jsPath, namespaceIdent, toolIdent, collided } = allocateUniqueToolJsPath(
      entry.server,
      entry.toolName,
      usedPaths,
      reservedRootKeys,
    );
    const annotations = toCodeModeAnnotations(entry.annotations);
    descriptors.push({
      canonicalName,
      ...(namespaceIdent ? { namespace: namespaceIdent } : {}),
      toolName: entry.toolName,
      jsPath,
      ...(!collided && toolIdent !== entry.toolName ? { rawAlias: entry.toolName } : {}),
      description: entry.description,
      inputSchema: isRecord(entry.inputSchema)
        ? entry.inputSchema
        : { type: "object", properties: {} },
      lazy: true,
      ...(annotations ? { annotations } : {}),
    });
  }

  for (const entry of input.builtInLazyTools ?? []) {
    const canonicalName = `built-in:${entry.server}/${entry.toolName}`;
    if (seenCanonical.has(canonicalName)) continue;
    seenCanonical.add(canonicalName);

    const { jsPath, namespaceIdent, toolIdent, collided } = allocateUniqueToolJsPath(
      entry.server,
      entry.toolName,
      usedPaths,
      reservedRootKeys,
    );
    descriptors.push({
      canonicalName,
      ...(namespaceIdent ? { namespace: namespaceIdent } : {}),
      toolName: entry.toolName,
      jsPath,
      ...(!collided && toolIdent !== entry.toolName ? { rawAlias: entry.toolName } : {}),
      description: entry.description,
      inputSchema: isRecord(entry.inputSchema)
        ? entry.inputSchema
        : { type: "object", properties: {} },
      lazy: true,
    });
  }

  return descriptors;
}

export function buildExecuteHostToolDefinition(options: {
  nonLazyTools: readonly CodeModeToolDescriptor[];
  hasLazyTools: boolean;
  backgroundTasksEnabled?: boolean;
}): JsonObject {
  const properties: JsonObject = {
    code: {
      type: "string",
      minLength: 1,
      description:
        "Plain JavaScript async body to run inside the QuickJS WASI sandbox. Supports top-level `await`, `return`, loops, conditionals, and `Promise.all`.",
    },
    ...(options.backgroundTasksEnabled
      ? { background: buildBackgroundOptionsSchema("execute") }
      : {}),
  };

  return {
    type: "function",
    function: {
      name: EXECUTE_TOOL_NAME,
      description: buildExecuteToolDescription(options.nonLazyTools, {
        hasLazyTools: options.hasLazyTools,
        includeBackgroundHint: options.backgroundTasksEnabled === true,
      }),
      parameters: {
        type: "object",
        properties,
        required: ["code"],
        additionalProperties: false,
      },
    },
  };
}

function extractOpenAiFunctionTool(
  definition: JsonValue,
): { name: string; description: string; parameters: Record<string, unknown> } | undefined {
  if (!isRecord(definition) || !isRecord(definition.function)) {
    return undefined;
  }
  const fn = definition.function;
  if (typeof fn.name !== "string" || !fn.name.trim()) {
    return undefined;
  }
  return {
    name: fn.name.trim(),
    description: typeof fn.description === "string" ? fn.description : "",
    parameters: isRecord(fn.parameters) ? fn.parameters : { type: "object", properties: {} },
  };
}

function toCodeModeAnnotations(
  annotations: McpToolIndexEntry["annotations"],
): CodeModeToolAnnotations | undefined {
  if (!annotations) return undefined;
  const result: CodeModeToolAnnotations = {
    ...(typeof annotations.readOnlyHint === "boolean"
      ? { readOnlyHint: annotations.readOnlyHint }
      : {}),
    ...(typeof annotations.openWorldHint === "boolean"
      ? { openWorldHint: annotations.openWorldHint }
      : {}),
  };
  return Object.keys(result).length > 0 ? result : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
