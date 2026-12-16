import { WorkspaceSelectorMenu as SharedWorkspaceSelectorMenu } from "@spiritagent/ui/chrome/workspace-selector-menu";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import type { DesktopSnapshot } from "@spiritagent/api/types";

export type WorkspaceSelectorMenuProps = {
  currentWorkspaceRoot: string;
  workspaceBinding: DesktopSnapshot["workspaceBinding"];
  availableWorkspaces: DesktopSnapshot["availableWorkspaces"];
  disabled?: boolean;
  onSelectWorkspace(workspaceRoot: string): void;
  onSelectNoWorkspace?(): void;
  onAddWorkspace?(): void;
  showNoWorkspaceOption?: boolean;
  triggerClassName?: string;
};

export function WorkspaceSelectorMenu(props: WorkspaceSelectorMenuProps) {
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

  return <SharedWorkspaceSelectorMenu {...props} labels={labels} />;
}
