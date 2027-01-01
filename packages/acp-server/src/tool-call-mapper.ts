import type { ToolKind } from "@agentclientprotocol/sdk";
import type { JsonValue } from "@spiritagent/agent-core";

export function mapToolNameToKind(toolName: string): ToolKind {
  switch (toolName) {
    case "read_file":
    case "ls":
      return "read";

    case "glob":
    case "grep":
      return "search";

    case "create_file":
    case "edit_file":
    case "apply_patch":
      return "edit";

    case "delete_file":
      return "delete";

    case "shell":
    case "execute":
      return "execute";

    case "web_fetch":
    case "web_search":
      return "fetch";

    default:
      return "other";
  }
}

export function buildToolCallTitle(toolName: string, argumentsInput: string | JsonValue): string {
  return buildToolCallTitleFromArgs(toolName, parseToolCallArguments(argumentsInput));
}

export function extractToolCallLocations(
  argumentsInput: string | JsonValue,
): Array<{ path: string; line?: number }> {
  return extractToolCallLocationsFromArgs(parseToolCallArguments(argumentsInput));
}

/**
 * Parses tool call arguments at most once and derives both title and locations.
 */
export function describeToolCall(
  toolName: string,
  argumentsInput: string | JsonValue,
): { title: string; locations: Array<{ path: string; line?: number }> } {
  const args = parseToolCallArguments(argumentsInput);
  return {
    title: buildToolCallTitleFromArgs(toolName, args),
    locations: extractToolCallLocationsFromArgs(args),
  };
}

function buildToolCallTitleFromArgs(
  toolName: string,
  args: Record<string, unknown> | undefined,
): string {
  if (!args) {
    return toolName;
  }

  switch (toolName) {
    case "external":
      return typeof args["title"] === "string" ? args["title"] : toolName;
    case "read_file":
      return (
        `Reading ${formatPath(args["path"])}` +
        (typeof args.rangeLabel === "string" ? " · " + args.rangeLabel : "")
      );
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
    case "set_thread_title": {
      const title = typeof args["title"] === "string" ? args["title"].trim() : "";
      return title ? `Renaming thread: ${truncate(title, 60)}` : "Renaming thread";
    }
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

function extractToolCallLocationsFromArgs(
  args: Record<string, unknown> | undefined,
): Array<{ path: string; line?: number }> {
  if (!args) {
    return [];
  }
  const path = args["path"] ?? args["file_path"] ?? args["file"] ?? extractApplyPatchPath(args);
  if (typeof path === "string" && path.length > 0) {
    return [{ path }];
  }
  return [];
}

/**
 * Fast pre-check that avoids calling `JSON.parse` (and constructing V8 SyntaxError stack traces)
 * on partial streaming JSON argument prefixes, including prefixes that happen to end on a `}`
 * inside an unclosed string literal or nested object.
 */
function isCompleteJsonObjectCandidate(input: string): boolean {
  let start = 0;
  let end = input.length - 1;
  while (start <= end && input.charCodeAt(start) <= 32) {
    start += 1;
  }
  while (end >= start && input.charCodeAt(end) <= 32) {
    end -= 1;
  }
  // 123 = '{', 125 = '}'
  if (end <= start || input.charCodeAt(start) !== 123 || input.charCodeAt(end) !== 125) {
    return false;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i <= end; i += 1) {
    const ch = input.charCodeAt(i);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === 92 /* \ */) {
        escaped = true;
      } else if (ch === 34 /* " */) {
        inString = false;
      }
    } else if (ch === 34 /* " */) {
      inString = true;
    } else if (ch === 123 /* { */) {
      depth += 1;
    } else if (ch === 125 /* } */) {
      depth -= 1;
      if (depth === 0 && i < end) {
        return false;
      }
      if (depth < 0) {
        return false;
      }
    }
  }
  return !inString && depth === 0;
}

export function parseToolCallArguments(
  input: string | JsonValue,
): Record<string, unknown> | undefined {
  let value: unknown = input;
  if (typeof input === "string") {
    if (!isCompleteJsonObjectCandidate(input)) {
      return undefined;
    }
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
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] ?? path;
}

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen - 1) + "…";
}
