import { Trash2 } from "lucide-react";

import { Button } from "@spiritagent/ui/button";
import { TooltipItem, useTooltipTriggerProps } from "@spiritagent/ui/tooltip";
import { RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { modelSettingsRowAriaLabel } from "@spiritagent/ui/model-picker";
import { cn } from "@spiritagent/ui/cn";
import type { SettingsModelProfile } from "./model-defaults";
import { modelRefKey, settingsModelRef } from "./model-defaults";
import { DESKTOP_LIST_ITEM_PRIMARY_CLASS } from "@/lib/desktop-typography";

export function ModelSettingsRowButton({
  model,
  displayTitle,
  defaultActionLabel,
  disabled,
  isHighlighted = false,
  showNativeTitle = true,
  onPointerEnter,
  onDefaultAction,
  removeManualModelLabel,
  onRemoveManualModel,
}: {
  model: SettingsModelProfile;
  displayTitle: string;
  defaultActionLabel: string;
  disabled: boolean;
  isHighlighted?: boolean;
  /** Suppresses the browser title when Tooltip details exist, so it does not cover the detail overlay. */
  showNativeTitle?: boolean;
  onPointerEnter?: () => void;
  onDefaultAction: () => void;
  removeManualModelLabel?: string;
  onRemoveManualModel?: () => void;
}) {
  const rowAriaLabel = modelSettingsRowAriaLabel(defaultActionLabel, model.name, displayTitle);

  if (onRemoveManualModel) {
    return (
      <div
        className={cn(
          "flex w-full items-center gap-2 px-4 sm:px-5",
          !disabled && "hover:bg-canvas-hover",
          isHighlighted && "bg-muted/30",
        )}
      >
        <RovingFocusItem
          asChild
          tabStopId={modelRefKey(settingsModelRef(model))}
          focusable={!disabled}
        >
          <button
            type="button"
            className="flex min-w-0 flex-1 appearance-none flex-col gap-2 bg-transparent py-3 text-start outline-none enabled:cursor-pointer focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
            disabled={disabled}
            title={showNativeTitle ? rowAriaLabel : undefined}
            aria-label={rowAriaLabel}
            onPointerEnter={onPointerEnter}
            onClick={onDefaultAction}
          >
            <div className="min-w-0 flex-1">
              <span className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}>{displayTitle}</span>
            </div>
          </button>
        </RovingFocusItem>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="shrink-0 text-muted-foreground hover:text-destructive"
          disabled={disabled}
          title={removeManualModelLabel}
          aria-label={removeManualModelLabel}
          onClick={onRemoveManualModel}
        >
          <Trash2 className="size-3.5" aria-hidden strokeWidth={1.75} />
        </Button>
      </div>
    );
  }

  return (
    <RovingFocusItem asChild tabStopId={modelRefKey(settingsModelRef(model))} focusable={!disabled}>
      <button
        type="button"
        className={cn(
          "flex w-full appearance-none flex-col gap-2 bg-transparent px-4 py-3 text-start outline-none enabled:cursor-pointer enabled:hover:bg-canvas-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5",
          isHighlighted && "bg-muted/30",
        )}
        disabled={disabled}
        title={showNativeTitle ? rowAriaLabel : undefined}
        aria-label={rowAriaLabel}
        onPointerEnter={onPointerEnter}
        onClick={onDefaultAction}
      >
        <div className="min-w-0 flex-1">
          <span className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}>{displayTitle}</span>
        </div>
      </button>
    </RovingFocusItem>
  );
}

export function ModelSettingsRowWithHover({
  model,
  displayTitle,
  defaultActionLabel,
  disabled,
  onDefaultAction,
  removeManualModelLabel,
  onRemoveManualModel,
}: {
  model: SettingsModelProfile;
  displayTitle: string;
  defaultActionLabel: string;
  disabled: boolean;
  onDefaultAction: () => void;
  removeManualModelLabel?: string;
  onRemoveManualModel?: () => void;
}) {
  const { onPointerEnter, isHighlighted } = useTooltipTriggerProps(model);

  return (
    <TooltipItem item={model}>
      <ModelSettingsRowButton
        model={model}
        displayTitle={displayTitle}
        defaultActionLabel={defaultActionLabel}
        disabled={disabled}
        isHighlighted={isHighlighted}
        showNativeTitle={false}
        onPointerEnter={onPointerEnter}
        onDefaultAction={onDefaultAction}
        removeManualModelLabel={removeManualModelLabel}
        onRemoveManualModel={onRemoveManualModel}
      />
    </TooltipItem>
  );
}
