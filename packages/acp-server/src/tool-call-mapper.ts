import type { ToolKind } from "@agentclientprotocol/sdk";
import type { JsonValue } from "@spiritagent/agent-core";

/**
 * Maps agent-core tool names to ACP ToolCall kinds and extracts metadata.
 *
 * ACP standard kinds: read, edit, delete, move, search, execute, think, fetch, other
 */
export function mapToolNameToKind(toolName: string): ToolKind {
  switch (toolName) {
    // File reading
    case "read_file":
    case "ls":
      return "read";

    // Search
    case "glob":
    case "grep":
      return "search";

    // File editing
    case "create_file":
    case "edit_file":
    case "apply_patch":
      return "edit";

    // File deletion
    case "delete_file":
      return "delete";

    // Command execution
    case "shell":
    case "execute":
      return "execute";

    // Web
    case "web_fetch":
    case "web_search":
      return "fetch";

    // Planning / thinking
    case "create_plan":
      return "think";

    // Everything else (MCP tools, generate_image, generate_video, etc.)
    default:
      return "other";
  }
}

/**
 * Generates a human-readable title for a tool call.
 */
export function buildToolCallTitle(toolName: string, argumentsInput: string | JsonValue): string {
  const args = parseArgumentsObject(argumentsInput);
  if (!args) {
    return toolName;
  }

  switch (toolName) {
    case "read_file":
      return `Reading ${formatPath(args["path"])}`;
    case "ls":
      return `Listing ${formatPath(args["path"])}`;
    case "create_file":
      return `Creating ${formatPath(args["path"])}`;
    case "edit_file":
      return `Editing ${formatPath(args["path"])}`;
    case "apply_patch": {
      const path = extractApplyPatchPath(args);
      return path ? `Applying patch: ${formatPath(path)}` : "Applying patch";
    }
    case "delete_file":
      return `Deleting ${formatPath(args["path"])}`;
    case "shell":
      return `Running: ${truncate(String(args["command"] ?? ""), 60)}`;
    case "execute":
      return `Executing: ${truncate(String(args["code"] ?? ""), 60)}`;
    case "subagent":
      return `Subagent: ${truncate(String(args["prompt"] ?? args["task"] ?? ""), 60)}`;
    case "delay":
      return "Delaying";
    case "stop_task":
      return `Stopping ${String(args["task_id"] ?? "")}`;
    case "glob":
      return `Searching files: ${String(args["pattern"] ?? "")}`;
    case "grep":
      return `Searching: ${String(args["query"] ?? args["pattern"] ?? args["regex"] ?? "")}`;
    case "web_fetch":
      return `Fetching ${String(args["url"] ?? "")}`;
    case "web_search":
      return `Searching web: ${String(args["query"] ?? "")}`;
    case "create_plan":
      return "Creating plan";
    case "generate_image":
      return "Generating image";
    case "tool_call": {
      const server = args["server"];
      const tool = args["toolName"];
      if (typeof server === "string" && typeof tool === "string" && server && tool) {
        return `MCP: ${server} / ${tool}`;
      }
      return toolName;
    }
    default:
      return toolName;
  }
}

/**
 * Extracts file locations from tool call arguments.
 */
export function extractToolCallLocations(
  argumentsInput: string | JsonValue,
): Array<{ path: string; line?: number }> {
  const args = parseArgumentsObject(argumentsInput);
  if (!args) {
    return [];
  }
  const path = args["path"] ?? args["file_path"] ?? args["file"] ?? extractApplyPatchPath(args);
  if (typeof path === "string" && path.length > 0) {
    return [{ path }];
  }
  return [];
}

function parseArgumentsObject(input: string | JsonValue): Record<string, unknown> | undefined {
  let value: unknown = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input);
    } catch {
      return undefined;
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function extractApplyPatchPath(args: Record<string, unknown>): string | undefined {
  const operation = args["operation"];
  if (typeof operation !== "object" || operation === null || Array.isArray(operation)) {
    return undefined;
  }
  const path = (operation as Record<string, unknown>)["path"];
  return typeof path === "string" && path.length > 0 ? path : undefined;
}

function formatPath(path: unknown): string {
  if (typeof path !== "string") return "";
  // Show just the filename for readability
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] ?? path;
}

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen - 1) + "…";
}
