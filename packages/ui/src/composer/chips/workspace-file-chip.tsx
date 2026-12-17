import { WorkspaceFileIconSlot } from "../workspace-file-icon-context.js";
import { ChipIcon, ChipLabel } from "./chip-shell.js";
import { NavigableChipShell } from "../chip-navigate-context.js";
import { workspaceFileBasename } from "../path-utils.js";
import {
  resolveWorkspaceFileChipPresentation,
  WORKSPACE_FILE_CHIP_CLASS,
  WORKSPACE_FILE_CHIP_ICON_CLASS,
} from "../workspace-file-chip-styles.js";
import { WORKSPACE_FILE_ICON_CHIP_SIZE_PX } from "../workspace-file-icon-sizes.js";

type WorkspaceFileChipProps = {
  path: string;
  sourceTabId?: string;
};

export function WorkspaceFileChip({ path, sourceTabId }: WorkspaceFileChipProps) {
  const normalized = path.replace(/\\/gu, "/");
  const presentation = resolveWorkspaceFileChipPresentation(normalized);
  return (
    <NavigableChipShell
      target={{
        kind: "workspaceFile",
        path: normalized,
        ...(sourceTabId ? { sourceTabId } : {}),
      }}
      data-chip-kind="workspaceFile"
      className={WORKSPACE_FILE_CHIP_CLASS}
      title={normalized}
      aria-label={normalized}
    >
      <ChipIcon className={WORKSPACE_FILE_CHIP_ICON_CLASS}>
        <WorkspaceFileIconSlot
          path={presentation.iconPath}
          kind={presentation.iconKind}
          size={WORKSPACE_FILE_ICON_CHIP_SIZE_PX}
        />
      </ChipIcon>
      <ChipLabel dir="ltr">{workspaceFileBasename(normalized)}</ChipLabel>
    </NavigableChipShell>
  );
}
