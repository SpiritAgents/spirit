import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { ShieldBan, ShieldCheck, type LucideIcon } from "lucide-react";
import { useState } from "react";

import {
  DESKTOP_GHOST_MENU_TRIGGER,
  DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
  DESKTOP_OVERLAY_SHORT_LIST_PADDING,
  DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH,
} from "../chrome.js";
import { cn } from "../cn.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../dropdown-menu.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip.js";
import { FONT_WEIGHT_NORMAL } from "../typography.js";

const DESKTOP_MENU_TRIGGER_TEXT_CLASS = cn("text-xs", FONT_WEIGHT_NORMAL);

export type ApprovalLevel = "default" | "bypass-approval";

export const APPROVAL_LEVEL_ICONS: Record<ApprovalLevel, LucideIcon> = {
  default: ShieldCheck,
  "bypass-approval": ShieldBan,
};

export type ApprovalLevelMenuLabels = {
  selectApprovalLevel: string;
  defaultLevel: string;
  bypassApproval: string;
};

export type ApprovalLevelMenuProps = {
  approvalLevel: ApprovalLevel;
  labels: ApprovalLevelMenuLabels;
  disabled?: boolean;
  onApprovalLevelChange(level: ApprovalLevel): void;
};

function approvalLevelTriggerIconClass(level: ApprovalLevel): string {
  if (level === "bypass-approval") {
    return "text-yellow-600 dark:text-yellow-500";
  }
  return "text-muted-foreground/80";
}

function approvalLevelTriggerTextClass(level: ApprovalLevel): string {
  if (level === "bypass-approval") {
    return "text-yellow-600 hover:text-yellow-600 dark:text-yellow-500 dark:hover:text-yellow-500";
  }
  return "text-muted-foreground";
}

function approvalLevelChevronClass(level: ApprovalLevel): string {
  if (level === "bypass-approval") {
    return "text-yellow-600/85 dark:text-yellow-500/80";
  }
  return "text-muted-foreground/80";
}

export function ApprovalLevelMenu({
  approvalLevel,
  labels,
  disabled = false,
  onApprovalLevelChange,
}: ApprovalLevelMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const options: ReadonlyArray<{ value: ApprovalLevel; label: string }> = [
    { value: "default", label: labels.defaultLevel },
    { value: "bypass-approval", label: labels.bypassApproval },
  ];
  const label =
    options.find((option) => option.value === approvalLevel)?.label ?? labels.defaultLevel;
  const TriggerIcon = APPROVAL_LEVEL_ICONS[approvalLevel];
  const suppressTooltip = menuOpen || disabled;

  return (
    <DropdownMenu onOpenChange={setMenuOpen}>
      <Tooltip
        open={suppressTooltip ? false : undefined}
        delayDuration={300}
        disableHoverableContent
      >
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={labels.selectApprovalLevel}
              disabled={disabled}
              className={cn(
                DESKTOP_GHOST_MENU_TRIGGER,
                DESKTOP_MENU_TRIGGER_TEXT_CLASS,
                approvalLevelTriggerTextClass(approvalLevel),
              )}
            >
              <TriggerIcon
                className={cn("size-3.5 shrink-0", approvalLevelTriggerIconClass(approvalLevel))}
                aria-hidden
                strokeWidth={1.75}
              />
              <span className="min-w-0 truncate">{label}</span>
              <ChevronDown
                className={cn("size-3 shrink-0", approvalLevelChevronClass(approvalLevel))}
                aria-hidden
                strokeWidth={1.75}
              />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {labels.selectApprovalLevel}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        side="top"
        className={cn(DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH, "p-0")}
      >
        <div className={DESKTOP_OVERLAY_SHORT_LIST_PADDING}>
          {options.map((option) => {
            const OptionIcon = APPROVAL_LEVEL_ICONS[option.value];
            return (
              <DropdownMenuItem
                key={option.value}
                onSelect={() => onApprovalLevelChange(option.value)}
                className={cn(
                  "gap-2",
                  approvalLevel === option.value && DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
                )}
              >
                <OptionIcon className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                {option.label}
              </DropdownMenuItem>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
