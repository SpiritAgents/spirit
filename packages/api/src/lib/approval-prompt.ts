import type { ToolApprovalPrompt, ToolApprovalRequest } from "@spiritagent/agent-core";
import type { ApprovalLevel } from "../approval-level.js";
import { formatLazyToolCallDetail } from "./lazy-tool-call-display.js";

export type ApprovalPromptTranslate = (key: string, options?: Record<string, unknown>) => string;

export type ApprovalPromptView = {
  title: string;
  primaryText?: string;
  body: string;
  hookMessage?: string;
  requestedApprovalLevel?: ApprovalLevel;
};

export function buildApprovalPromptView(
  prompt: ToolApprovalPrompt,
  toolName: string,
  t: ApprovalPromptTranslate,
): ApprovalPromptView {
  const request = prompt.request;
  return {
    title: request ? approvalViewTitle(request, toolName, t) : toolName,
    ...(request?.kind === "mcp_access" && request.primaryText
      ? { primaryText: request.primaryText }
      : {}),
    body: request ? approvalViewBody(request, t) : "",
    ...(prompt.kind === "hook"
      ? { hookMessage: prompt.message?.trim() || t("approval.hookFallback", { tool: toolName }) }
      : {}),
    ...(request?.kind === "mcp_access" && request.requestedApprovalLevel
      ? { requestedApprovalLevel: request.requestedApprovalLevel }
      : {}),
  };
}

function approvalViewTitle(
  request: ToolApprovalRequest,
  toolName: string,
  t: ApprovalPromptTranslate,
): string {
  if (request.kind === "shell") {
    const reason = request.reason?.trim();
    if (reason) {
      return reason;
    }
    return t("approval.title.runCommand");
  }
  switch (request.kind) {
    case "web_fetch":
      return t("approval.title.fetchWebPage", { url: request.url });
    case "read_path":
      if (request.operation === "ls") {
        return t("approval.title.listDirectory", { path: request.path });
      }
      // Ask rules and hook gates can also target workspace files; the "outside the workspace"
      // title only fits truly external reads.
      return request.workspaceExternal === false
        ? t("approval.title.readFile")
        : t("approval.title.readFileOutsideWorkspace");
    case "create_file":
      return t("approval.title.createFile");
    case "edit_file":
      return t("approval.title.editFile");
    case "delete_file":
      return t("approval.title.deleteFile");
    case "apply_patch":
      if (request.operation === "create_file") {
        return t("approval.title.createFile");
      }
      if (request.operation === "update_file") {
        return t("approval.title.editFile");
      }
      if (request.operation === "delete_file") {
        return t("approval.title.deleteFile");
      }
      return t("approval.title.applyPatch");
    case "mcp_access":
      return request.title;
    case "lazy_tool_call":
      if (request.provider === "mcp") {
        return formatLazyToolCallDetail("mcp", request.server, request.tool, request);
      }
      return t("approval.title.lazyToolCall");
    default:
      return toolName;
  }
}

function approvalViewBody(request: ToolApprovalRequest, t: ApprovalPromptTranslate): string {
  switch (request.kind) {
    // Shell cards render the command as a Shiki block; the body stays the raw command for the
    // timeline detail lines and notifications (the shell card filters the duplicated line).
    case "shell":
      return request.command;
    case "web_fetch":
      return "";
    case "read_path":
      return t("approval.field.path", { path: request.path });
    case "create_file":
      return [
        t("approval.field.path", { path: request.path }),
        t("approval.field.contentLength", { chars: request.contentChars }),
      ].join("\n");
    case "edit_file":
      return [
        t("approval.field.path", { path: request.path }),
        t("approval.field.oldTextLength", { chars: request.oldChars }),
        t("approval.field.newTextLength", { chars: request.newChars }),
      ].join("\n");
    case "delete_file":
      return t("approval.field.path", { path: request.path });
    case "apply_patch":
      return [
        t("approval.field.path", { path: request.path }),
        ...(request.diffLines !== undefined
          ? [t("approval.field.diffLines", { lines: request.diffLines })]
          : []),
      ].join("\n");
    case "mcp_access":
      return request.body ?? "";
    case "lazy_tool_call": {
      if (request.provider === "mcp") {
        return request.arguments === undefined ? "" : JSON.stringify(request.arguments, null, 2);
      }
      const argsText =
        request.arguments === undefined
          ? t("approval.field.noArguments")
          : JSON.stringify(request.arguments, null, 2);
      return [
        t("approval.field.provider", { provider: request.provider }),
        t("approval.field.server", { server: request.server }),
        t("approval.field.tool", { tool: request.tool }),
        t("approval.field.arguments", { arguments: argsText }),
      ].join("\n");
    }
  }
}
