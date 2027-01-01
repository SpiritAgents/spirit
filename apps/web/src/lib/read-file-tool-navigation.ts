import { isMarkdownPath, looksLikeAbsolutePath } from "@spiritagent/ui/rendering/file-picker-path";
import { readFilePathFromArgs } from "@/lib/read-file-skill-display";
import { parseToolArgsExcerpt } from "@/lib/tool-args-excerpt";
import { normalizeWorkspaceEntryRel } from "@/lib/workspace-entry-path-sync";
import type { EditorFileTarget } from "@/lib/workspace-editor-navigation";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

import { tryResolveWorkspaceRelativePath } from "@spiritagent/ui/rendering/path-within-root";
export { tryResolveWorkspaceRelativePath } from "@spiritagent/ui/rendering/path-within-root";

function viewModeForPath(path: string): EditorFileTarget["viewMode"] {
  return isMarkdownPath(path) ? "preview" : "edit";
}

export function resolveReadFileEditorTarget(
  rawPath: string,
  workspaceRoot: string,
): EditorFileTarget | null {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return null;
  }

  if (!looksLikeAbsolutePath(trimmed)) {
    const relativePath = normalizeWorkspaceEntryRel(trimmed);
    return {
      scope: "workspace",
      relativePath,
      viewMode: viewModeForPath(relativePath),
    };
  }

  const relativePath = tryResolveWorkspaceRelativePath(workspaceRoot, trimmed);
  if (relativePath) {
    return {
      scope: "workspace",
      relativePath,
      viewMode: viewModeForPath(relativePath),
    };
  }

  return {
    scope: "external",
    absolutePath: trimmed,
    viewMode: viewModeForPath(trimmed),
  };
}

export function resolveReadFileTargetFromTool(
  tool: Pick<ToolBlockSnapshot, "argsExcerpt" | "headline" | "detailLines">,
  workspaceRoot: string,
  args = parseToolArgsExcerpt(tool.argsExcerpt) ?? null,
): EditorFileTarget | null {
  return resolveReadFileEditorTarget(readFilePathFromArgs(args), workspaceRoot);
}
