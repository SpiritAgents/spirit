import { WorkspaceSelectorMenu } from "@spiritagent/ui/chrome/workspace-selector-menu";
import { useMemo } from "react";

import { useTranslation } from "@/lib/desktop-preview-i18n";
import type { DesktopAvailableWorkspace, DesktopWorkspaceBinding } from "@/types/spirit-desktop";

export type EmptyStateWorkspaceSelectorProps = {
  currentWorkspaceRoot: string;
  workspaceBinding: DesktopWorkspaceBinding;
  availableWorkspaces: readonly DesktopAvailableWorkspace[];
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
  const { t } = useTranslation();
  const labels = useMemo(
    () => ({
      selectWorkspace: t("app.selectWorkspace"),
      searchWorkspace: t("app.searchWorkspace"),
      addWorkspace: t("app.addWorkspace"),
      noWorkspace: t("app.noWorkspace"),
      noMatches: t("app.noMatches"),
      currentWorkspace: t("threadSidebar.currentWorkspace"),
    }),
    [t],
  );

  return (
    <div className="flex min-w-0 grow basis-12 justify-start">
      <WorkspaceSelectorMenu
        currentWorkspaceRoot={currentWorkspaceRoot}
        workspaceBinding={workspaceBinding}
        availableWorkspaces={availableWorkspaces}
        labels={labels}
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
