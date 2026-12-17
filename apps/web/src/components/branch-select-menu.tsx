import { BranchSelectMenu as SharedBranchSelectMenu } from "@spiritagent/ui/chrome/branch-select-menu";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

export type BranchSelectMenuProps = {
  branches: readonly string[];
  selectedBranch?: string;
  currentBranch?: string;
  disabled?: boolean;
  onBranchChange(branch: string): void;
};

export function BranchSelectMenu(props: BranchSelectMenuProps) {
  const { t } = useTranslation();
  const labels = useMemo(
    () => ({
      selectBranch: t("composer.selectBranch"),
      noBranch: t("error.noBranch"),
    }),
    [t],
  );

  return <SharedBranchSelectMenu {...props} labels={labels} />;
}
