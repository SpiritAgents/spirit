import {
  isWorkspaceReferenceDirectoryPath,
  normalizeWorkspaceReferenceDirectoryPath,
} from "@spiritagent/api/workspace-file-reference-query";
import { DESKTOP_COMMAND_PALETTE_ITEM_TONE } from "@/lib/desktop-chrome";
import { workspaceFileBasename } from "@spiritagent/ui/rendering/file-picker-path";
import { WorkspaceFileIcon } from "@spiritagent/ui/rendering/workspace-file-icon";
import { DESKTOP_LIST_ITEM_PRIMARY_CLASS } from "@/lib/desktop-typography";
import { cn } from "@spiritagent/ui/cn";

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
        className={cn("text-popover-foreground", DESKTOP_COMMAND_PALETTE_ITEM_TONE)}
      />
      <span
        className={cn(
          "shrink-0 whitespace-nowrap leading-6",
          DESKTOP_COMMAND_PALETTE_ITEM_TONE,
          DESKTOP_LIST_ITEM_PRIMARY_CLASS,
        )}
      >
        {basename}
      </span>
      {showRelativePath ? (
        <span className="min-w-0 flex-1 truncate text-xs leading-6 text-muted-foreground">
          {displayPath}
        </span>
      ) : null}
    </div>
  );
}
