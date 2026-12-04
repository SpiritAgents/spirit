import path from "node:path";

import type { ToolApprovalPrompt, ToolApprovalRequest } from "@spiritagent/agent-core";
import { formatTitleFromId } from "@spiritagent/api/display-title";
import { WELL_KNOWN_CASING_OVERRIDES } from "@spiritagent/api/well-known-casing";
import i18n from "@spiritagent/sessions/lib/i18n-host";

/** Languages whose sentences lowercase a leading common word; German capitalizes nouns and CJK has no case. */
const LOWERCASE_EMBEDDED_PHRASE_LANGUAGES = new Set(["en", "es", "fr", "pt", "ru"]);

/**
 * Shell reasons are imperative phrases written to stand alone ("List directory contents"); the
 * approval question embeds them mid-sentence ("Allow Spirit to list directory contents?"). Only a
 * plain capitalized first word is lowercased, so acronyms and brands ("API", "GitHub") keep
 * their casing.
 */
function embedPhrase(phrase: string): string {
  const language = i18n.resolvedLanguage ?? i18n.language;
  if (!LOWERCASE_EMBEDDED_PHRASE_LANGUAGES.has(language.split("-")[0] ?? "")) {
    return phrase;
  }
  return phrase.replace(
    /^(\p{Lu})(\p{Ll}*)(?=[\s,.;:!?]|$)/u,
    (_match, first: string, rest: string) => `${first.toLocaleLowerCase(language)}${rest}`,
  );
}

function readableId(id: string): string {
  return formatTitleFromId(id, { casingOverrides: WELL_KNOWN_CASING_OVERRIDES });
}

/** Where a file-tool target sits relative to the session workspace. */
type ApprovalTargetPath = {
  /** Workspace-relative path inside the workspace, else the absolute path. */
  displayPath: string;
  /** Containing directory in the same form; undefined at the workspace top level. */
  directory: string | undefined;
  name: string;
};

function approvalTargetPath(toolPath: string, workspaceRoot: string): ApprovalTargetPath {
  const absolute = path.resolve(workspaceRoot, toolPath.trim());
  const relative = path.relative(workspaceRoot, absolute);
  const insideWorkspace =
    relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
  const name = path.basename(absolute);
  if (!insideWorkspace) {
    return { displayPath: absolute, directory: path.dirname(absolute), name };
  }
  const displayPath = relative.split(path.sep).join("/");
  const directory = path.posix.dirname(displayPath);
  return { displayPath, directory: directory === "." ? undefined : directory, name };
}

export type ApprovalNotificationInput = {
  prompt: ToolApprovalPrompt;
  toolName: string;
  workspaceRoot: string;
};

function fileOperationBody(
  operation: "create" | "edit" | "delete",
  toolPath: string,
  workspaceRoot: string,
): string {
  const target = approvalTargetPath(toolPath, workspaceRoot);
  if (operation === "create") {
    return target.directory === undefined
      ? i18n.t("notification.approval.body.createFile", { name: target.name })
      : i18n.t("notification.approval.body.createFileIn", {
          name: target.name,
          directory: target.directory,
        });
  }
  return i18n.t(
    operation === "edit"
      ? "notification.approval.body.editFile"
      : "notification.approval.body.deleteFile",
    { path: target.displayPath },
  );
}

function requestBody(
  request: ToolApprovalRequest,
  input: Omit<ApprovalNotificationInput, "prompt">,
): string {
  switch (request.kind) {
    case "shell": {
      const reason = request.reason?.trim();
      return reason
        ? i18n.t("notification.approval.body.shell", { reason: embedPhrase(reason) })
        : i18n.t("notification.approval.body.shellCommand", {
            command: request.command.trim(),
          });
    }
    case "create_file":
      return fileOperationBody("create", request.path, input.workspaceRoot);
    case "edit_file":
      return fileOperationBody("edit", request.path, input.workspaceRoot);
    case "delete_file":
      return fileOperationBody("delete", request.path, input.workspaceRoot);
    case "apply_patch":
      return fileOperationBody(
        request.operation === "create_file"
          ? "create"
          : request.operation === "delete_file"
            ? "delete"
            : "edit",
        request.path,
        input.workspaceRoot,
      );
    case "create_plan":
      return i18n.t("notification.approval.body.createPlan", {
        name: request.planName.trim(),
      });
    case "create_automation":
      return i18n.t("notification.approval.body.createAutomation", {
        title: request.title.trim(),
      });
    case "web_fetch":
      return i18n.t("notification.approval.body.webFetch", { url: request.url });
    case "read_path":
      // The read descriptor path is already workspace-relative inside the workspace.
      return i18n.t(
        request.operation === "ls"
          ? "notification.approval.body.listDirectory"
          : "notification.approval.body.readFile",
        { path: request.path },
      );
    case "mcp_access":
      return i18n.t("notification.approval.body.useResource", {
        subject: request.subject,
      });
    case "lazy_tool_call": {
      if (request.provider === "mcp") {
        // Spec display names (`serverInfo.title`, tool `title`) ride on the approval request.
        return i18n.t("notification.approval.body.mcpTool", {
          server: request.serverTitle || readableId(request.server),
          tool: request.toolTitle || readableId(request.tool),
        });
      }
      return i18n.t("notification.approval.body.tool", {
        tool: readableId(request.tool),
      });
    }
  }
}

/** Structured "Allow …?" question for an approval notification body. */
export function approvalNotificationBody(input: ApprovalNotificationInput): string {
  const { prompt, ...rest } = input;
  if (prompt.kind === "tool") {
    return requestBody(prompt.request, rest);
  }
  // A hook ask carrying the host's structured request reads like the direct approval; a bare
  // hook ask has only its own message to explain what it gates.
  if (prompt.request) {
    return requestBody(prompt.request, rest);
  }
  return (
    prompt.message?.trim() ||
    i18n.t("notification.approval.body.tool", { tool: readableId(input.toolName) })
  );
}
