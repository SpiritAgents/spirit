import {
  WORK_LOCATION_ICONS,
  WorkLocationMenu as SharedWorkLocationMenu,
  type WorkLocationMenuProps as SharedProps,
} from "@spiritagent/ui/chrome/work-location-menu";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

export { WORK_LOCATION_ICONS };

export type WorkLocationMenuProps = Omit<SharedProps, "labels">;

export function WorkLocationMenu(props: WorkLocationMenuProps) {
  const { t } = useTranslation();
  const labels = useMemo(
    () => ({
      selectWorkLocation: t("composer.selectWorkLocation"),
      local: t("composer.workLocationLocal"),
      newWorktree: t("composer.workLocationNewWorktree"),
      worktrees: t("composer.workLocationWorktrees"),
      searchWorktrees: t("composer.searchWorktrees"),
      noMatches: t("app.noMatches"),
    }),
    [t],
  );

  return <SharedWorkLocationMenu {...props} labels={labels} />;
}
