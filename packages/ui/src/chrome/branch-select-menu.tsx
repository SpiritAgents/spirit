import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { GitBranch } from "lucide-react";
import { useState } from "react";

import {
  DESKTOP_GHOST_MENU_TRIGGER,
  DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
  DESKTOP_OVERLAY_LIST_WIDTH,
  DESKTOP_OVERLAY_SHORT_LIST_PADDING,
} from "../chrome.js";
import { cn } from "../cn.js";
import { useDirection } from "../direction.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../dropdown-menu.js";
import { useTruncatedElement } from "../hooks/use-truncated-element.js";
import { ScrollArea } from "../scroll-area.js";
import {
  Tooltip,
  TooltipContent,
  TooltipItem,
  TooltipTrigger,
  useOptionalTooltipStableActions,
} from "../tooltip.js";
import { FONT_WEIGHT_NORMAL } from "../typography.js";

const DESKTOP_MENU_TRIGGER_TEXT_CLASS = cn("text-xs", FONT_WEIGHT_NORMAL);

export type BranchSelectMenuLabels = {
  selectBranch: string;
  noBranch: string;
};

export type BranchSelectMenuProps = {
  branches: readonly string[];
  selectedBranch?: string;
  currentBranch?: string;
  labels: BranchSelectMenuLabels;
  disabled?: boolean;
  onBranchChange(branch: string): void;
};

function BranchSelectMenuItem({
  branch,
  activeBranch,
  onSelect,
}: {
  branch: string;
  activeBranch?: string;
  onSelect(): void;
}) {
  const { ref: labelRef, isTruncated } = useTruncatedElement<HTMLSpanElement>(branch);

  return (
    <TooltipItem item={isTruncated ? branch : null}>
      <DropdownMenuItem
        onSelect={onSelect}
        className={cn(
          "min-w-0",
          DESKTOP_MENU_TRIGGER_TEXT_CLASS,
          activeBranch === branch && DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
        )}
      >
        <span ref={labelRef} className="min-w-0 truncate">
          {branch}
        </span>
      </DropdownMenuItem>
    </TooltipItem>
  );
}

export function BranchSelectMenu({
  branches,
  selectedBranch,
  currentBranch,
  labels,
  disabled = false,
  onBranchChange,
}: BranchSelectMenuProps) {
  const isRtl = useDirection() === "rtl";
  const tooltipActions = useOptionalTooltipStableActions();
  const [menuOpen, setMenuOpen] = useState(false);
  const activeBranch = selectedBranch ?? currentBranch;
  const label = activeBranch ?? labels.noBranch;
  const triggerDisabled = disabled || branches.length === 0;
  const suppressTooltip = menuOpen || triggerDisabled;
  const { ref: labelRef, isTruncated: isLabelTruncated } =
    useTruncatedElement<HTMLSpanElement>(label);
  const tooltipText = isLabelTruncated ? label : labels.selectBranch;

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        setMenuOpen(open);
        if (!open) {
          tooltipActions?.dismissIfOpen();
        }
      }}
    >
      <Tooltip
        open={suppressTooltip ? false : undefined}
        delayDuration={300}
        disableHoverableContent
      >
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={labels.selectBranch}
              disabled={triggerDisabled}
              className={cn(
                DESKTOP_GHOST_MENU_TRIGGER,
                "max-w-[min(12rem,28vw)]",
                DESKTOP_MENU_TRIGGER_TEXT_CLASS,
                "text-muted-foreground",
              )}
            >
              <GitBranch
                className="size-3.5 shrink-0 text-muted-foreground/80"
                aria-hidden
                strokeWidth={1.75}
              />
              <span ref={labelRef} className="min-w-0 flex-1 truncate">
                {label}
              </span>
              <ChevronDown
                className="size-3 shrink-0 text-muted-foreground/80"
                aria-hidden
                strokeWidth={1.75}
              />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {tooltipText}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        side="top"
        className={cn(DESKTOP_OVERLAY_LIST_WIDTH, "p-0")}
      >
        <ScrollArea
          type="always"
          className="[&>[data-radix-scroll-area-viewport]]:max-h-[min(18rem,var(--radix-dropdown-menu-content-available-height))] [&>[data-radix-scroll-area-viewport]]:overscroll-contain"
          onWheel={(event) => {
            event.stopPropagation();
          }}
          onTouchMove={(event) => {
            event.stopPropagation();
          }}
        >
          <div className={cn(DESKTOP_OVERLAY_SHORT_LIST_PADDING, "pe-2")}>
            <Tooltip<string>
              getItemId={(branch) => branch}
              delayDuration={300}
              disableHoverableContent
            >
              <Tooltip.Zone>
                {branches.map((branch) => (
                  <BranchSelectMenuItem
                    key={branch}
                    branch={branch}
                    activeBranch={activeBranch}
                    onSelect={() => onBranchChange(branch)}
                  />
                ))}
              </Tooltip.Zone>
              <TooltipContent side={isRtl ? "left" : "right"} sideOffset={8}>
                {(activeItem) => (typeof activeItem === "string" ? activeItem : null)}
              </TooltipContent>
            </Tooltip>
          </div>
        </ScrollArea>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
