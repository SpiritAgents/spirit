import { SidebarLeft } from "@spiritagent/icons/sidebar-left";
import { SidebarLeftCollapsed } from "@spiritagent/icons/sidebar-left-collapsed";
import type { ReactNode } from "react";

import { Button } from "../button.js";
import { cn } from "../cn.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip.js";
import { DESKTOP_CHROME_TOGGLE_ICON_BTN } from "./chrome-tokens.js";

export type ThreadSidebarToggleButtonProps = {
  open: boolean;
  onToggle: () => void;
  panelId?: string;
  ariaLabel?: string;
  tooltipContent?: ReactNode;
  tooltipAlign?: "start" | "center" | "end";
  className?: string;
};

export function ThreadSidebarToggleButton({
  open,
  onToggle,
  panelId = "thread-sidebar-panel",
  ariaLabel,
  tooltipContent,
  tooltipAlign = "center",
  className,
}: ThreadSidebarToggleButtonProps) {
  return (
    <Tooltip delayDuration={300} disableHoverableContent>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn(DESKTOP_CHROME_TOGGLE_ICON_BTN, className)}
          onClick={onToggle}
          aria-label={ariaLabel}
          aria-expanded={open}
          {...(open ? { "aria-controls": panelId } : {})}
        >
          {open ? (
            <SidebarLeft className="size-3.5 rtl:scale-x-[-1]" aria-hidden strokeWidth={1.75} />
          ) : (
            <SidebarLeftCollapsed
              className="size-3.5 rtl:scale-x-[-1]"
              aria-hidden
              strokeWidth={1.75}
            />
          )}
        </Button>
      </TooltipTrigger>
      {tooltipContent ? (
        <TooltipContent side="top" align={tooltipAlign} sideOffset={4}>
          {tooltipContent}
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}
