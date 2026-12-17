import type { ApprovalLevel } from "@spiritagent/api/approval-level";
import {
  APPROVAL_LEVEL_ICONS,
  ApprovalLevelMenu as SharedApprovalLevelMenu,
} from "@spiritagent/ui/chrome/approval-level-menu";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

export { APPROVAL_LEVEL_ICONS };

export type ApprovalLevelMenuProps = {
  approvalLevel: ApprovalLevel;
  disabled?: boolean;
  onApprovalLevelChange(level: ApprovalLevel): void;
};

export function ApprovalLevelMenu(props: ApprovalLevelMenuProps) {
  const { t } = useTranslation();
  const labels = useMemo(
    () => ({
      selectApprovalLevel: t("composer.selectApprovalLevel"),
      defaultLevel: t("composer.approvalDefault"),
      bypassApproval: t("composer.approvalBypass"),
    }),
    [t],
  );

  return <SharedApprovalLevelMenu {...props} labels={labels} />;
}
