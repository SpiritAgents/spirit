import { BranchSelectMenu as SharedBranchSelectMenu } from "@spiritagent/ui/chrome/branch-select-menu";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

export type BranchSelectMenuProps = {
  branches: readonly string[];
  occupiedBranches?: ReadonlyMap<string, string>;
  selectedBranch?: string;
  currentBranch?: string;
  loading?: boolean;
  disabled?: boolean;
  onBranchChange(branch: string): void;
};

export function BranchSelectMenu({ loading, ...props }: BranchSelectMenuProps) {
  const { t } = useTranslation();
  const labels = useMemo(
    () => ({
      selectBranch: t("composer.selectBranch"),
      noBranch: t("error.noBranch"),
      branchCheckedOutAt: (worktreePath: string) =>
        t("composer.branchCheckedOutAt", { worktreePath }),
    }),
    [t],
  );

  return (
    <SharedBranchSelectMenu
      {...props}
      labels={labels}
      loadingLabel={loading ? t("common.loading") : undefined}
    />
  );
}
