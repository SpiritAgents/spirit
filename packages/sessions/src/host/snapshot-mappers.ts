import type {
  PendingAssistantAux,
  PendingMcpResource,
  PendingToolApprovalSnapshot,
} from "@spiritagent/api/types";
import type { RuntimePendingApproval } from "@spiritagent/agent-core";
import type { DesktopToolRequest } from "@spiritagent/api/commands";
import {
  fileContentPreviewForApprovalRequest,
  fileDiffPreviewsForApprovalRequest,
} from "../lib/approval-file-previews.js";
import { buildApprovalPromptView } from "@spiritagent/api/lib/approval-prompt";
import i18n from "@spiritagent/i18n/host";
import { reasonForShellTool, toolCardSummaryCopy } from "./message-ordering.js";

export function mapPendingMcpResources(
  resources: readonly PendingMcpResource[],
): PendingMcpResource[] {
  return resources.map((resource) => ({
    server: resource.server,
    displayName: resource.displayName,
    uri: resource.uri,
    ...(resource.mimeType ? { mimeType: resource.mimeType } : {}),
    readAtUnixMs: resource.readAtUnixMs,
    content: resource.content,
  }));
}

export function mapPendingAuxState(
  pendingAux: PendingAssistantAux | undefined,
): PendingAssistantAux | undefined {
  if (!pendingAux) {
    return undefined;
  }
  return {
    kind: pendingAux.kind,
    statusText: pendingAux.statusText,
    ...(pendingAux.detailText ? { detailText: pendingAux.detailText } : {}),
  };
}

export function mapPendingToolApproval(
  input: RuntimePendingApproval<
    | DesktopToolRequest
    | { name: "external"; title: string; method: string; input?: unknown; hookMessage?: string }
  >,
): PendingToolApprovalSnapshot {
  // An unclassified operation has no Spirit permission target or guidance channel.
  const request = input.request;
  if (request.name === "external") {
    const raw = request.title.trim() || input.toolName;
    const provider = input.hostUi?.providerTool;
    const title = toolCardSummaryCopy(provider?.headlines, raw, "pending-approval").headline;
    return {
      toolName: title,
      ...(title !== raw ? { primaryText: raw } : {}),
      prompt: "",
      oneTimeOnly: true,
      ...(request.hookMessage ? { hookMessage: request.hookMessage } : {}),
      ...(input.requestId ? { requestId: input.requestId } : {}),
      ...(input.subagentSessionId ? { subagentSessionId: input.subagentSessionId } : {}),
      ...(request.input != null
        ? { toolCallArgumentsJson: JSON.stringify(request.input, null, 2) }
        : {}),
    };
  }
  const { title, primaryText, body, hookMessage, requestedApprovalLevel } = buildApprovalPromptView(
    input.prompt,
    input.toolName,
    i18n.t,
  );
  const structuredRequest = input.prompt.request;
  // A structured reason can carry a host warning about the execution scope.
  const hookShellReason =
    input.prompt.kind === "hook" &&
    !(structuredRequest?.kind === "shell" && structuredRequest.reason?.trim())
      ? reasonForShellTool(input.toolName, input.request)
      : undefined;
  const shellCommand = structuredRequest?.kind === "shell" ? structuredRequest.command : undefined;
  const toolCallArgumentsJson =
    structuredRequest?.kind === "lazy_tool_call" &&
    structuredRequest.provider === "mcp" &&
    structuredRequest.arguments !== undefined
      ? JSON.stringify(structuredRequest.arguments, null, 2)
      : undefined;
  const fileDiffPreviews = structuredRequest
    ? fileDiffPreviewsForApprovalRequest(structuredRequest)
    : undefined;
  const fileContentPreview = structuredRequest
    ? fileContentPreviewForApprovalRequest(structuredRequest)
    : undefined;
  return {
    toolName: hookShellReason ?? title,
    ...(input.requestId ? { requestId: input.requestId } : {}),
    ...(primaryText ? { primaryText } : {}),
    prompt: body,
    ...(shellCommand !== undefined ? { shellCommand } : {}),
    ...(toolCallArgumentsJson !== undefined ? { toolCallArgumentsJson } : {}),
    ...(fileDiffPreviews !== undefined ? { fileDiffPreviews } : {}),
    ...(fileContentPreview !== undefined ? { fileContentPreview } : {}),
    ...(hookMessage !== undefined ? { hookMessage } : {}),
    ...(requestedApprovalLevel !== undefined ? { requestedApprovalLevel } : {}),
    ...(input.rememberTarget !== undefined ? { rememberTarget: input.rememberTarget } : {}),
    ...(typeof input.subagentSessionId === "string" && input.subagentSessionId.trim()
      ? { subagentSessionId: input.subagentSessionId.trim() }
      : {}),
  };
}
