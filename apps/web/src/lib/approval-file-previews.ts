import type { ToolApprovalRequest } from "@spiritagent/agent-core";

import { monacoLanguageId } from "@spiritagent/ui/rendering/monaco-language";
import type { FileContentPreviewPayload, FileDiffPreviewPayload } from "@spiritagent/api/types";

export function fileDiffPreviewsForApprovalRequest(
  request: ToolApprovalRequest,
): FileDiffPreviewPayload[] | undefined {
  const preview = "fileDiffPreview" in request ? request.fileDiffPreview : undefined;
  if (!preview) {
    return undefined;
  }
  return [
    {
      relativePath: preview.path,
      languageId: monacoLanguageId(preview.path),
      original: preview.original,
      modified: preview.modified,
      // Delete frames start collapsed: the content is only context for the decision.
      ...(preview.operation === "delete" ? { defaultOpen: false } : {}),
    },
  ];
}

export function fileContentPreviewForApprovalRequest(
  request: ToolApprovalRequest,
): FileContentPreviewPayload | undefined {
  if (request.kind !== "read_path") {
    return undefined;
  }
  const preview = request.fileContentPreview;
  if (!preview) {
    return undefined;
  }
  return {
    relativePath: preview.path,
    languageId: request.operation === "ls" ? "plaintext" : monacoLanguageId(preview.path),
    content: preview.content,
    ...(request.operation === "ls" ? { directory: true } : {}),
  };
}
