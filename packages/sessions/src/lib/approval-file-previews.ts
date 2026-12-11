import type { ToolApprovalRequest } from "@spiritagent/agent-core";
import type { FileContentPreviewPayload, FileDiffPreviewPayload } from "@spiritagent/api/types";

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  md: "markdown",
  mdx: "markdown",
  css: "css",
  scss: "scss",
  sass: "scss",
  less: "less",
  html: "html",
  htm: "html",
  yml: "yaml",
  yaml: "yaml",
  rs: "rust",
  py: "python",
  toml: "ini",
  xml: "xml",
  svg: "xml",
  sql: "sql",
  sh: "shell",
  ps1: "powershell",
};

function previewLanguageId(relativePath: string): string {
  const lower = relativePath.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot + 1) : "";
  return EXTENSION_LANGUAGE_MAP[ext] ?? "plaintext";
}

/**
 * Maps the executor-produced previews on a ToolApprovalRequest to the render payloads of the
 * approval card. Shared by the host snapshot mapper (real approvals) and the approval demo
 * gallery, so the demo always renders through the same path as real cards.
 */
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
      languageId: previewLanguageId(preview.path),
      original: preview.original,
      modified: preview.modified,
      // Delete frames start collapsed: the content is only context for the decision.
      ...(preview.operation === "delete" ? { defaultOpen: false } : {}),
    },
  ];
}

/** Out-of-workspace read approvals: clean line-numbered content, expanded by default. */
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
    languageId: request.operation === "ls" ? "plaintext" : previewLanguageId(preview.path),
    content: preview.content,
    ...(request.operation === "ls" ? { directory: true } : {}),
  };
}
