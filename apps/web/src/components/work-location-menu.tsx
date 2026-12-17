import type { WorkLocationKind } from "@spiritagent/api/work-location";
import {
  WORK_LOCATION_ICONS,
  WorkLocationMenu as SharedWorkLocationMenu,
} from "@spiritagent/ui/chrome/work-location-menu";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

export { WORK_LOCATION_ICONS };

export type WorkLocationMenuProps = {
  workLocation: WorkLocationKind;
  disabled?: boolean;
  onWorkLocationChange(workLocation: WorkLocationKind): void;
};

export function WorkLocationMenu(props: WorkLocationMenuProps) {
  const { t } = useTranslation();
  const labels = useMemo(
    () => ({
      selectWorkLocation: t("composer.selectWorkLocation"),
      local: t("composer.workLocationLocal"),
      newWorktree: t("composer.workLocationNewWorktree"),
    }),
    [t],
  );

  return <SharedWorkLocationMenu {...props} labels={labels} />;
}
