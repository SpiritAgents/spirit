import { ChevronLeft } from "@spiritagent/icons/chevron-left";
import { ChevronRight } from "@spiritagent/icons/chevron-right";
import type { ReactNode } from "react";

import { Button } from "../button.js";
import { cn } from "../cn.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip.js";
import { DESKTOP_CHROME_TOGGLE_ICON_BTN } from "./chrome-tokens.js";

export type HistoryNavigationButtonsProps = {
  canGoBack: boolean;
  canGoForward: boolean;
  onGoBack?: () => void;
  onGoForward?: () => void;
  backAriaLabel: string;
  forwardAriaLabel: string;
  backTooltipContent?: ReactNode;
  forwardTooltipContent?: ReactNode;
  className?: string;
};

export function HistoryNavigationButtons({
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  backAriaLabel,
  forwardAriaLabel,
  backTooltipContent,
  forwardTooltipContent,
  className,
}: HistoryNavigationButtonsProps) {
  return (
    <div
      data-spirit-surface="history-nav-controls"
      data-no-pane-drag
      className={cn(
        "electron-no-drag inline-flex shrink-0 cursor-default items-center gap-0.5",
        className,
      )}
    >
      <Tooltip delayDuration={300} disableHoverableContent>
        <TooltipTrigger asChild>
          <span className="electron-no-drag inline-flex">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={DESKTOP_CHROME_TOGGLE_ICON_BTN}
              disabled={!canGoBack}
              onClick={() => {
                onGoBack?.();
              }}
              aria-label={backAriaLabel}
            >
              <ChevronLeft className="size-3.5 rtl:scale-x-[-1]" aria-hidden strokeWidth={1.75} />
            </Button>
          </span>
        </TooltipTrigger>
        {backTooltipContent ? (
          <TooltipContent side="top" align="center" sideOffset={4}>
            {backTooltipContent}
          </TooltipContent>
        ) : null}
      </Tooltip>

      <Tooltip delayDuration={300} disableHoverableContent>
        <TooltipTrigger asChild>
          <span className="electron-no-drag inline-flex">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={DESKTOP_CHROME_TOGGLE_ICON_BTN}
              disabled={!canGoForward}
              onClick={() => {
                onGoForward?.();
              }}
              aria-label={forwardAriaLabel}
            >
              <ChevronRight className="size-3.5 rtl:scale-x-[-1]" aria-hidden strokeWidth={1.75} />
            </Button>
          </span>
        </TooltipTrigger>
        {forwardTooltipContent ? (
          <TooltipContent side="top" align="center" sideOffset={4}>
            {forwardTooltipContent}
          </TooltipContent>
        ) : null}
      </Tooltip>
    </div>
  );
}

export type DarwinPinnedTopChromeProps = {
  threadSidebarOpen: boolean;
  sidebarToggle: ReactNode;
  navControls: ReactNode;
};

/**
 * macOS windowed top-left pinned chrome cluster (sidebar toggle followed by back/forward controls).
 * Mounted once at the main-frame level before the sidebar so keyboard Tab order follows visual order
 * and the back/forward pair glides smoothly between the expanded sidebar edge and beside the toggle.
 */
export function DarwinPinnedTopChrome({
  threadSidebarOpen,
  sidebarToggle,
  navControls,
}: DarwinPinnedTopChromeProps) {
  return (
    <>
      <div data-darwin-pinned-sidebar-toggle>{sidebarToggle}</div>
      <div
        data-darwin-pinned-nav-controls
        data-thread-sidebar-open={threadSidebarOpen ? "true" : "false"}
      >
        {navControls}
      </div>
    </>
  );
}
