import type { ToolApprovalPrompt, ToolApprovalRequest } from "@spiritagent/agent-core";
import { formatTitleFromId } from "@spiritagent/api/display-title";
import { WELL_KNOWN_CASING_OVERRIDES } from "@spiritagent/api/well-known-casing";

function mcpDisplayName(id: string, title?: string): string {
  return (
    title?.trim() ||
    formatTitleFromId(id.trim().replaceAll(".", " "), {
      casingOverrides: WELL_KNOWN_CASING_OVERRIDES,
    })
  );
}

/**
 * ACP-side display text for a pending approval. ACP has no localization layer, so the
 * permission bridge builds the English text itself from the structured prompt.
 */
export function buildApprovalPromptText(
  prompt: ToolApprovalPrompt,
  toolName: string,
): { title: string; body: string } {
  const hookMessage =
    prompt.kind === "hook"
      ? prompt.message?.trim() || `Hook requested approval for ${toolName}.`
      : undefined;
  const request = prompt.request;
  if (request?.kind === "mcp_access") {
    const level = request.requestedApprovalLevel
      ? request.requestedApprovalLevel === "bypass-approval"
        ? "Bypass approval"
        : "Default approval"
      : undefined;
    if (hookMessage) {
      // Some ACP clients only display the title. Keep the requested level visible there.
      return {
        title: level ? `[${level}] ${request.title}` : request.title,
        body: [hookMessage, request.primaryText, request.body].filter(Boolean).join("\n"),
      };
    }
    const body = [
      request.title,
      request.primaryText,
      request.body,
      level ? `Run approval: ${level}` : undefined,
    ]
      .filter(Boolean)
      .join("\n");
    return { title: body, body };
  }
  const body = request ? approvalRequestText(request) : "";
  if (hookMessage) {
    return { title: toolName, body: [hookMessage, body].filter(Boolean).join("\n") };
  }
  return { title: body, body };
}

function approvalRequestText(
  request: Exclude<ToolApprovalRequest, { kind: "mcp_access" }>,
): string {
  switch (request.kind) {
    case "shell":
      return [
        ...(request.reason?.trim() ? [`Reason: ${request.reason.trim()}`] : []),
        "High-risk tool call: shell",
        `Terminal: ${request.terminal}`,
        `Command: ${request.command}`,
      ].join("\n");
    case "web_fetch":
      return (
        `High-risk tool call: fetch web page\nURL: ${request.url}\n\n` +
        "The body will enter the conversation; confirm the source is trustworthy — malicious pages may attempt prompt injection."
      );
    case "read_path": {
      const action = request.operation === "ls" ? "List directory" : "Read file";
      const title =
        request.workspaceExternal === false
          ? action
          : `High-risk tool call: ${action} outside the workspace`;
      return `${title}\nPath: ${request.path}`;
    }
    case "create_file":
      return `High-risk tool call: create file\nPath: ${request.path}\nContent length: ${request.contentChars} chars`;
    case "edit_file":
      return `High-risk tool call: edit file (exact replacement)\nPath: ${request.path}\nOld text length: ${request.oldChars} chars\nNew text length: ${request.newChars} chars`;
    case "delete_file":
      return `High-risk tool call: delete file\nPath: ${request.path}`;
    case "apply_patch":
      return (
        `High-risk tool call: apply_patch (${request.operation})\n` +
        `Path: ${request.path}` +
        (request.diffLines !== undefined ? `\nDiff lines: ${request.diffLines}` : "")
      );
    case "lazy_tool_call": {
      const argsText =
        request.arguments === undefined ? "(none)" : JSON.stringify(request.arguments, null, 2);
      const headline =
        request.provider === "mcp"
          ? "High-risk tool call: MCP tool_call"
          : `High-risk tool call: tool_call\nprovider: ${request.provider}`;
      // MCP names prefer the spec titles (serverInfo.title, tool title) over readable ids.
      const server =
        request.provider === "mcp"
          ? mcpDisplayName(request.server, request.serverTitle)
          : request.server;
      const tool =
        request.provider === "mcp" ? mcpDisplayName(request.tool, request.toolTitle) : request.tool;
      return `${headline}\nServer: ${server}\nTool: ${tool}\nArguments:\n${argsText}`;
    }
  }
}
