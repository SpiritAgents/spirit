import {
  isWorkspaceReferenceDirectoryPath,
  normalizeWorkspaceReferenceDirectoryPath,
} from "@spiritagent/api/workspace-file-reference-query";
import { DESKTOP_COMMAND_PALETTE_ITEM_FOREGROUND } from "@/lib/desktop-chrome";
import { DESKTOP_LIST_ITEM_PRIMARY_CLASS } from "@/lib/desktop-typography";
import { cn } from "@spiritagent/ui/cn";
import { workspaceFileBasename } from "@spiritagent/ui/rendering/file-picker-path";
import { WorkspaceFileIcon } from "@spiritagent/ui/rendering/workspace-file-icon";

type WorkspaceFilePickerRowProps = {
  path: string;
};

export function WorkspaceFilePickerRow({ path }: WorkspaceFilePickerRowProps) {
  const isDirectory = isWorkspaceReferenceDirectoryPath(path);
  const displayPath = isDirectory ? normalizeWorkspaceReferenceDirectoryPath(path) : path;
  const iconKind = isDirectory ? "dir" : "file";
  const basename = workspaceFileBasename(displayPath);
  // For files/directories directly under the workspace root, the relative path equals the
  // basename, so the gray path text carries no extra information
  const showRelativePath = basename !== displayPath;

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
      <WorkspaceFileIcon
        path={displayPath}
        kind={iconKind}
        className={DESKTOP_COMMAND_PALETTE_ITEM_FOREGROUND}
      />
      <span
        className={cn(
          "min-w-0 truncate",
          DESKTOP_COMMAND_PALETTE_ITEM_FOREGROUND,
          DESKTOP_LIST_ITEM_PRIMARY_CLASS,
        )}
      >
        {basename}
      </span>
      {showRelativePath ? (
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{displayPath}</span>
      ) : null}
    </div>
  );
}
