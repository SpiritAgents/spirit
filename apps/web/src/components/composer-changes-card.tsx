import { useTranslation } from "react-i18next";

import { EditFileLineDeltaBadge } from "@spiritagent/ui/rendering/edit-file-line-delta-badge";
import {
  desktopComposerChipSurfaceClass,
  desktopFloatingComposerChipSurfaceClass,
} from "@/lib/desktop-translucency-surface";
import type { EditFileLineDelta } from "@/lib/edit-file-line-delta";
import { cn } from "@spiritagent/ui/cn";

export function ComposerChangesCard({
  delta,
  onOpenGitTab,
  useTranslucency = false,
  surfaceAppearance = "default",
}: {
  delta: EditFileLineDelta;
  onOpenGitTab: () => void;
  useTranslucency?: boolean;
  surfaceAppearance?: "default" | "floating-frosted";
}) {
  const { t } = useTranslation();

  return (
    <button
      type="button"
      data-spirit-surface="composer-changes-card"
      className={cn(
        "inline-flex h-7 min-h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 leading-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        surfaceAppearance === "floating-frosted"
          ? desktopFloatingComposerChipSurfaceClass(useTranslucency)
          : desktopComposerChipSurfaceClass(useTranslucency),
      )}
      onClick={onOpenGitTab}
      aria-label={t("composer.changesAria")}
    >
      <span className="font-sans text-xs font-normal leading-none text-muted-foreground">
        {t("composer.changes")}
      </span>
      <EditFileLineDeltaBadge delta={delta} className="font-normal" />
    </button>
  );
}
