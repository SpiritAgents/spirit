import path from "node:path";
import type { DescribeAcpTool } from "@spiritagent/acp-client";

export const describeTool: DescribeAcpTool = (call, cwd) => {
  const raw = call.rawInput;
  const input =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const title = call.title?.trim() || call.kind || "Tool";
  const external = {
    name: typeof input.ToolName === "string" ? input.ToolName : (call.kind ?? "external"),
    operation: {
      kind: "external" as const,
      title,
      ...(typeof input.ServerName === "string" && typeof input.ToolName === "string"
        ? { mcp: { server: input.ServerName, tool: input.ToolName } }
        : {}),
    },
  };
  // ACP 'execute' also represents MCP calls and delegated work. Never parse the display title.
  if ("ServerName" in input || "ToolName" in input) return external;
  if (
    call.kind === "execute" &&
    typeof input.CommandLine === "string" &&
    input.CommandLine.trim()
  ) {
    const directory = input.Cwd ?? input.WorkingDirectory ?? cwd;
    if (typeof directory !== "string" || !directory.trim()) return external;
    return {
      name: "shell",
      operation: {
        kind: "shell",
        command: input.CommandLine,
        cwd: path.resolve(cwd, directory),
        ...(input.BypassSandbox === true ? { unsandboxed: true } : {}),
      },
    };
  }
  if (call.kind === "fetch" && typeof input.Url === "string")
    return { name: "web_fetch", operation: { kind: "web_fetch", url: input.Url } };
  const diffs = call.content?.filter((c) => c.type === "diff") ?? [];
  const target = input.Path ?? input.DirectoryPath ?? diffs[0]?.path;
  if (typeof target !== "string" || !target.trim() || diffs.length > 1) return external;
  const file = path.resolve(cwd, target);
  if (
    diffs.some((diff) => path.resolve(cwd, diff.path) !== file) ||
    call.locations?.some((loc) => path.resolve(cwd, loc.path) !== file)
  )
    return external;
  if (call.kind === "read" || (call.kind === "search" && input.DirectoryPath)) {
    const kind = input.DirectoryPath ? "ls" : "read_file";
    return { name: kind, operation: { kind, path: file } };
  }
  if (call.kind === "delete")
    return { name: "delete_file", operation: { kind: "delete_file", path: file } };
  if (call.kind === "edit") {
    const original = diffs[0]?.oldText ?? input.Target;
    const modified = diffs[0]?.newText ?? input.Replacement ?? input.Content;
    const kind =
      original == null && typeof input.Content === "string" ? "create_file" : "edit_file";
    return {
      name: kind,
      operation: {
        kind,
        path: file,
        ...(typeof original === "string" ? { original } : {}),
        ...(typeof modified === "string" ? { modified } : {}),
      },
    };
  }
  return external;
};

/** Preserve the command output and normalize the CLI exit status for Spirit's shell card. */
export function normalizeEvent(event: import("@spiritagent/provider").HarnessEvent) {
  if (event.type !== "tool" || event.tool.operation.kind !== "shell" || event.phase === "start")
    return event;
  const raw = event.output;
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    typeof raw.output !== "string" ||
    !(typeof raw.exit_code === "number" || raw.exit_code === null)
  )
    return event;
  const { exit_code: exitCode, ...rest } = raw;
  return {
    ...event,
    phase: exitCode === 0 ? event.phase : ("error" as const),
    output: { ...rest, exitCode },
  };
}
