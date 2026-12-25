import { Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { modelRefKey } from "@spiritagent/ui/model-picker";
import { RovingFocusAction, RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { TooltipItem } from "@spiritagent/ui/tooltip";
import { cn } from "@spiritagent/ui/cn";
import type { SettingsModelProfile } from "./model-defaults";
import { DESKTOP_LIST_ITEM_PRIMARY_CLASS } from "@/lib/desktop-typography";

export function ModelSettingsRow({
  model,
  displayTitle,
  disabled,
  onRemove,
}: {
  model: SettingsModelProfile;
  displayTitle: string;
  disabled: boolean;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  const tabStopId = modelRefKey(model.ref);
  return (
    <TooltipItem item={model} asChild>
      <RovingFocusItem asChild tabStopId={tabStopId}>
        <div
          role="group"
          aria-label={
            displayTitle === model.name ? displayTitle : `${displayTitle} (${model.name})`
          }
          className="flex w-full min-w-0 items-center gap-2 px-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 sm:px-5"
        >
          <span
            className={cn(DESKTOP_LIST_ITEM_PRIMARY_CLASS, "min-w-0 flex-1 py-3 wrap-anywhere")}
          >
            {displayTitle}
          </span>
          {onRemove ? (
            <RovingFocusAction tabStopId={tabStopId}>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="shrink-0 text-muted-foreground hover:text-destructive"
                disabled={disabled}
                title={t("settings.removeManualModel")}
                aria-label={t("settings.removeManualModel")}
                onClick={onRemove}
              >
                <Trash2 className="size-3.5" aria-hidden strokeWidth={1.75} />
              </Button>
            </RovingFocusAction>
          ) : null}
        </div>
      </RovingFocusItem>
    </TooltipItem>
  );
}
