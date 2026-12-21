import { WorkspaceSelectorMenu } from "@/components/workspace-selector-menu";
import type { DesktopSnapshot } from "@spiritagent/api/types";

export type EmptyStateWorkspaceSelectorProps = {
  currentWorkspaceRoot: string;
  workspaceBinding: DesktopSnapshot["workspaceBinding"];
  availableWorkspaces: DesktopSnapshot["availableWorkspaces"];
  disabled?: boolean;
  onSelectWorkspace(workspaceRoot: string): void;
  onSelectNoWorkspace(): void;
  onAddWorkspace?(): void;
};

export function EmptyStateWorkspaceSelector({
  currentWorkspaceRoot,
  workspaceBinding,
  availableWorkspaces,
  disabled,
  onSelectWorkspace,
  onSelectNoWorkspace,
  onAddWorkspace,
}: EmptyStateWorkspaceSelectorProps) {
  return (
    <div className="flex min-w-0 grow basis-12 justify-start">
      <WorkspaceSelectorMenu
        currentWorkspaceRoot={currentWorkspaceRoot}
        workspaceBinding={workspaceBinding}
        availableWorkspaces={availableWorkspaces}
        disabled={disabled}
        onSelectWorkspace={onSelectWorkspace}
        onSelectNoWorkspace={onSelectNoWorkspace}
        onAddWorkspace={onAddWorkspace}
        showNoWorkspaceOption
        triggerClassName="max-w-[min(24rem,100%)]"
      />
    </div>
  );
}
