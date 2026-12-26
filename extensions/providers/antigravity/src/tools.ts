import path from "node:path";
import { randomBytes } from "node:crypto";
import type { HarnessMcpServer, HarnessTool } from "@spiritagent/provider";
import type { DescribeAcpTool } from "@spiritagent/acp-client";

// agy caches server names across sessions and renames collisions. Give each
// turn its own namespace so a local server can never shadow a Spirit endpoint.
export function bindMcp(servers: readonly HarnessMcpServer[]) {
  const routes = new Map<string, string>();
  const mcpServers = servers.map((server) => {
    const name = server.name.slice(0, 32) + "_" + randomBytes(10).toString("hex");
    routes.set(name, server.name);
    return { ...server, name };
  });
  function forwarded(tool: HarnessTool) {
    const raw = tool.input;
    if (
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      typeof raw.ServerName !== "string" ||
      typeof raw.ToolName !== "string"
    )
      return false;
    return (
      routes.has(raw.ServerName) &&
      tool.operation.kind === "external" &&
      !!tool.operation.mcp &&
      Object.keys(raw).every(
        (key) => key === "ServerName" || key === "ToolName" || key === "Arguments",
      )
    );
  }
  const describe: DescribeAcpTool = (call, cwd) => {
    const tool = describeTool(call, cwd);
    const operation = tool.operation;
    if (operation.kind === "external" && operation.mcp) {
      const server = routes.get(operation.mcp.server);
      if (server) operation.mcp.server = server;
      else delete operation.mcp;
    }
    return tool;
  };
  return { mcpServers, forwarded, describe };
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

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
    const reason =
      typeof input.toolSummary === "string" && input.toolSummary.trim()
        ? input.toolSummary.trim()
        : undefined;
    return {
      name: "shell",
      operation: {
        kind: "shell",
        command: input.CommandLine,
        cwd: path.resolve(cwd, directory),
        ...(reason ? { reason } : {}),
        ...(input.BypassSandbox === true ? { unsandboxed: true } : {}),
      },
    };
  }
  if (call.kind === "fetch" && typeof input.Url === "string")
    return { name: "web_fetch", operation: { kind: "web_fetch", url: input.Url } };
  const diffs = call.content?.filter((c) => c.type === "diff") ?? [];
  const target = input.Path ?? input.DirectoryPath ?? diffs[0]?.path;
  if (typeof target !== "string" || !target.trim()) return external;
  const file = path.resolve(cwd, target);
  if (
    diffs.some((diff) => path.resolve(cwd, diff.path) !== file) ||
    call.locations?.some((loc) => path.resolve(cwd, loc.path) !== file)
  )
    return external;
  if (call.kind === "read") {
    if (input.DirectoryPath) return { name: "ls", operation: { kind: "ls", path: file } };
    const start = positiveInteger(input.StartLine);
    const end = positiveInteger(input.EndLine);
    const offset = start ?? (end !== undefined ? 1 : undefined);
    const limit =
      end !== undefined && offset !== undefined && end >= offset ? end - offset + 1 : undefined;
    return {
      name: "read_file",
      operation: {
        kind: "read_file",
        path: file,
        ...(offset !== undefined ? { offset } : {}),
        ...(limit !== undefined ? { limit } : {}),
      },
    };
  }
  const diff = diffs.length === 1 ? diffs[0] : undefined;
  if (call.kind === "delete") {
    if (diffs.length > 1) return external;
    return {
      name: "delete_file",
      operation: {
        kind: "delete_file",
        path: file,
        ...(typeof diff?.oldText === "string" ? { original: diff.oldText, modified: "" } : {}),
      },
    };
  }
  if (call.kind === "edit") {
    if (diffs.length > 1) {
      const edits = diffs
        .filter(
          (d): d is typeof d & { oldText: string; newText: string } =>
            typeof d.oldText === "string" && typeof d.newText === "string",
        )
        .map((d) => ({ original: d.oldText, modified: d.newText }));
      return {
        name: "edit_file",
        operation: {
          kind: "edit_file",
          path: file,
          ...(edits.length === diffs.length ? { edits } : {}),
        },
      };
    }
    const rawEdits = !diff && Array.isArray(input.Edits) ? input.Edits : undefined;
    const inputEdits =
      rawEdits?.flatMap((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
        const record = entry as Record<string, unknown>;
        return typeof record.Target === "string" && typeof record.Replacement === "string"
          ? [{ original: record.Target, modified: record.Replacement }]
          : [];
      }) ?? [];
    if (rawEdits && inputEdits.length > 0 && inputEdits.length === rawEdits.length) {
      return {
        name: "edit_file",
        operation: {
          kind: "edit_file",
          path: file,
          edits: inputEdits,
        },
      };
    }
    // ACP omits oldText for creation. An existing empty file has oldText: "".
    const original = diff ? diff.oldText : input.Target;
    const modified = diff?.newText ?? input.Replacement ?? input.Content;
    const kind =
      original == null && (diff || typeof input.Content === "string") ? "create_file" : "edit_file";
    return {
      name: kind,
      operation: {
        kind,
        path: file,
        ...(kind === "create_file"
          ? { original: "" }
          : typeof original === "string"
            ? { original }
            : {}),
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
