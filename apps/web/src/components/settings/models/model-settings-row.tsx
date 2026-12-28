import { modelRefKey } from "@spiritagent/ui/model-picker";
import { RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { TooltipItem } from "@spiritagent/ui/tooltip";
import { cn } from "@spiritagent/ui/cn";
import type { SettingsModelProfile } from "./model-defaults";
import { DESKTOP_LIST_ITEM_PRIMARY_CLASS } from "@/lib/desktop-typography";

export function ModelSettingsRow({
  model,
  displayTitle,
}: {
  model: SettingsModelProfile;
  displayTitle: string;
}) {
  return (
    <TooltipItem item={model} asChild>
      <RovingFocusItem asChild tabStopId={modelRefKey(model.ref)}>
        <div
          role="group"
          aria-label={
            displayTitle === model.name ? displayTitle : `${displayTitle} (${model.name})`
          }
          className={cn(
            DESKTOP_LIST_ITEM_PRIMARY_CLASS,
            "w-full min-w-0 px-4 py-3 wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 sm:px-5",
          )}
        >
          {displayTitle}
        </div>
      </RovingFocusItem>
    </TooltipItem>
  );
}
