import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { GitFork, Monitor, type LucideIcon } from "lucide-react";
import { useState } from "react";

import {
  DESKTOP_GHOST_MENU_TRIGGER,
  DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
  DESKTOP_OVERLAY_SHORT_LIST_PADDING,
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

export type WorkLocationKind = "local" | "worktree";

const WORK_LOCATION_OPTIONS: readonly WorkLocationKind[] = ["local", "worktree"];

export const WORK_LOCATION_ICONS: Record<WorkLocationKind, LucideIcon> = {
  local: Monitor,
  worktree: GitFork,
};

export type WorkLocationMenuLabels = {
  selectWorkLocation: string;
  local: string;
  newWorktree: string;
};

export type WorkLocationMenuProps = {
  workLocation: WorkLocationKind;
  labels: WorkLocationMenuLabels;
  disabled?: boolean;
  onWorkLocationChange(workLocation: WorkLocationKind): void;
};

export function WorkLocationMenu({
  workLocation,
  labels,
  disabled = false,
  onWorkLocationChange,
}: WorkLocationMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const workLocationOptionLabel = (kind: WorkLocationKind) =>
    kind === "worktree" ? labels.newWorktree : labels.local;
  const label = workLocationOptionLabel(workLocation);
  const TriggerIcon = WORK_LOCATION_ICONS[workLocation];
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
              aria-label={labels.selectWorkLocation}
              disabled={disabled}
              className={cn(
                DESKTOP_GHOST_MENU_TRIGGER,
                DESKTOP_MENU_TRIGGER_TEXT_CLASS,
                "text-muted-foreground",
              )}
            >
              <TriggerIcon
                className="size-3.5 shrink-0 text-muted-foreground/80"
                aria-hidden
                strokeWidth={1.75}
              />
              <span className="min-w-0 truncate">{label}</span>
              <ChevronDown
                className="size-3 shrink-0 text-muted-foreground/80"
                aria-hidden
                strokeWidth={1.75}
              />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {labels.selectWorkLocation}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" side="top" className="min-w-[9.5rem] p-0">
        <div className={DESKTOP_OVERLAY_SHORT_LIST_PADDING}>
          {WORK_LOCATION_OPTIONS.map((option) => {
            const Icon = WORK_LOCATION_ICONS[option];
            return (
              <DropdownMenuItem
                key={option}
                onSelect={() => onWorkLocationChange(option)}
                className={cn(
                  "flex items-center gap-2",
                  workLocation === option && DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                <span className="min-w-0 truncate">{workLocationOptionLabel(option)}</span>
              </DropdownMenuItem>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
