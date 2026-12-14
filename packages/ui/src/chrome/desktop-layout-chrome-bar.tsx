import { Plus } from "@spiritagent/icons/plus";
import { SidebarLeft } from "@spiritagent/icons/sidebar-left";
import { SidebarLeftCollapsed } from "@spiritagent/icons/sidebar-left-collapsed";
import { SidebarRight } from "@spiritagent/icons/sidebar-right";
import { SidebarRightCollapsed } from "@spiritagent/icons/sidebar-right-collapsed";
import type { DragEvent, ReactNode } from "react";

import { Button } from "../button.js";
import { cn } from "../cn.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip.js";
import {
  DESKTOP_CHROME_TOGGLE_ICON_BTN,
  DESKTOP_SHELL_LAYOUT_TRANSITION,
} from "./chrome-tokens.js";

export type DesktopLayoutChromeBarProps = {
  toolbarAriaLabel: string;
  threadSidebarOpen: boolean;
  /** ID of the sidebar panel controlled by the toggle button. */
  threadSidebarPanelId?: string;
  /** Custom sidebar toggle slot (e.g. desktop Darwin-pinned toggle); falls back to built-in toggle when `onToggleThreadSidebar` is provided. */
  sidebarToggleSlot?: ReactNode;
  showThreadSidebarToggle?: boolean;
  onToggleThreadSidebar?: () => void;
  sidebarToggleAriaLabel?: string;
  sidebarToggleTooltipContent?: ReactNode;
  /** Leading spacer when macOS traffic lights own the toggle slot. */
  leadingInset?: boolean;
  onNewThread?: () => void;
  newThreadBusy?: boolean;
  newThreadAriaLabel?: string;
  newThreadTooltipContent?: ReactNode;
  /** Pin the new-thread button above a fullscreen workspace tools overlay. */
  workspaceToolsChromePinned?: boolean;
  /** Fade center breadcrumb and trailing controls while tools panel is fullscreen. */
  workspaceToolsFullScreen?: boolean;
  /** Center breadcrumb or session header content. */
  breadcrumb?: ReactNode;
  /** Optional controls rendered before the workspace tools toggle (e.g. split/session menu). */
  trailingLeadingSlot?: ReactNode;
  showWorkspaceToggle: boolean;
  workspaceToolsOpen?: boolean;
  /** ID of the workspace tools panel controlled by the toggle button. */
  workspaceToolsPanelId?: string;
  onToggleWorkspaceTools?: () => void;
  workspaceToggleAriaLabel?: string;
  workspaceToggleTooltipContent?: ReactNode;
  /** Optional portals/dialogs rendered inside the toolbar root. */
  afterToolbar?: ReactNode;
  className?: string;
  paneId?: string;
  draggable?: boolean;
  onDragStart?: (event: DragEvent<HTMLDivElement>) => void;
  onDragEnd?: (event: DragEvent<HTMLDivElement>) => void;
  onDragOver?: (event: DragEvent<HTMLDivElement>) => void;
};

export function DesktopLayoutChromeBar({
  toolbarAriaLabel,
  threadSidebarOpen,
  threadSidebarPanelId = "thread-sidebar-panel",
  sidebarToggleSlot,
  showThreadSidebarToggle = true,
  onToggleThreadSidebar,
  sidebarToggleAriaLabel,
  sidebarToggleTooltipContent,
  leadingInset,
  onNewThread,
  newThreadBusy = false,
  newThreadAriaLabel = "New Thread",
  newThreadTooltipContent,
  workspaceToolsChromePinned = false,
  workspaceToolsFullScreen = false,
  breadcrumb,
  trailingLeadingSlot,
  showWorkspaceToggle,
  workspaceToolsOpen = false,
  workspaceToolsPanelId = "workspace-tools-panel",
  onToggleWorkspaceTools,
  workspaceToggleAriaLabel,
  workspaceToggleTooltipContent,
  afterToolbar,
  className,
  paneId,
  draggable,
  onDragStart,
  onDragEnd,
  onDragOver,
}: DesktopLayoutChromeBarProps) {
  const showTrailingActions = showWorkspaceToggle || Boolean(trailingLeadingSlot);
  const fadeClass = cn(
    "transition-opacity duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
    workspaceToolsFullScreen && "pointer-events-none opacity-0",
  );

  const defaultSidebarToggle =
    showThreadSidebarToggle && onToggleThreadSidebar ? (
      <Tooltip delayDuration={300} disableHoverableContent>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn(DESKTOP_CHROME_TOGGLE_ICON_BTN, "me-1")}
            onClick={onToggleThreadSidebar}
            aria-label={sidebarToggleAriaLabel}
            aria-expanded={threadSidebarOpen}
            {...(threadSidebarOpen ? { "aria-controls": threadSidebarPanelId } : {})}
          >
            {threadSidebarOpen ? (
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
        {sidebarToggleTooltipContent ? (
          <TooltipContent side="top" sideOffset={4}>
            {sidebarToggleTooltipContent}
          </TooltipContent>
        ) : null}
      </Tooltip>
    ) : null;

  return (
    <div
      role="toolbar"
      aria-label={toolbarAriaLabel}
      data-spirit-surface="layout-chrome"
      data-thread-sidebar-open={threadSidebarOpen ? "true" : "false"}
      data-macos-leading-inset={
        leadingInset !== undefined ? (leadingInset ? "true" : "false") : undefined
      }
      data-pane-id={paneId}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      className={cn(
        "flex h-8 shrink-0 items-center gap-2 px-2",
        showTrailingActions ? "justify-between" : "justify-start",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center">
        {sidebarToggleSlot !== undefined ? sidebarToggleSlot : defaultSidebarToggle}
        {onNewThread && showThreadSidebarToggle ? (
          <>
            <div
              data-workspace-tools-pinned-new-thread={workspaceToolsChromePinned ? "" : undefined}
            >
              <div
                className={cn(
                  "shrink-0 overflow-hidden",
                  DESKTOP_SHELL_LAYOUT_TRANSITION,
                  threadSidebarOpen
                    ? "pointer-events-none me-0 w-0 opacity-0"
                    : "me-1 w-7 opacity-100",
                )}
                aria-hidden={threadSidebarOpen}
              >
                <Tooltip delayDuration={300} disableHoverableContent>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className={DESKTOP_CHROME_TOGGLE_ICON_BTN}
                      onClick={onNewThread}
                      disabled={newThreadBusy}
                      tabIndex={threadSidebarOpen ? -1 : undefined}
                      aria-label={newThreadAriaLabel}
                    >
                      <Plus className="size-3.5" aria-hidden strokeWidth={1.75} />
                    </Button>
                  </TooltipTrigger>
                  {newThreadTooltipContent ? (
                    <TooltipContent side="top" align="center" sideOffset={4}>
                      {newThreadTooltipContent}
                    </TooltipContent>
                  ) : null}
                </Tooltip>
              </div>
            </div>
            {workspaceToolsChromePinned && !threadSidebarOpen ? (
              <div
                className={cn(
                  "me-1 h-7 w-7 shrink-0 overflow-hidden",
                  DESKTOP_SHELL_LAYOUT_TRANSITION,
                )}
                aria-hidden
              />
            ) : null}
          </>
        ) : null}
        {breadcrumb ? (
          <div
            aria-hidden={workspaceToolsFullScreen || undefined}
            inert={workspaceToolsFullScreen || undefined}
            className={cn("flex min-w-0 flex-1 items-center", fadeClass)}
          >
            {breadcrumb}
          </div>
        ) : null}
      </div>
      {showTrailingActions ? (
        <div
          aria-hidden={workspaceToolsFullScreen || undefined}
          inert={workspaceToolsFullScreen || undefined}
          className={cn("flex shrink-0 items-center gap-1", fadeClass)}
          data-no-pane-drag
        >
          {trailingLeadingSlot}
          {showWorkspaceToggle ? (
            <Tooltip delayDuration={300} disableHoverableContent>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={DESKTOP_CHROME_TOGGLE_ICON_BTN}
                  onClick={() => onToggleWorkspaceTools?.()}
                  aria-label={workspaceToggleAriaLabel}
                  aria-expanded={workspaceToolsOpen}
                  {...(workspaceToolsOpen ? { "aria-controls": workspaceToolsPanelId } : {})}
                >
                  {workspaceToolsOpen ? (
                    <SidebarRight
                      className="size-3.5 rtl:scale-x-[-1]"
                      aria-hidden
                      strokeWidth={1.75}
                    />
                  ) : (
                    <SidebarRightCollapsed
                      className="size-3.5 rtl:scale-x-[-1]"
                      aria-hidden
                      strokeWidth={1.75}
                    />
                  )}
                </Button>
              </TooltipTrigger>
              {workspaceToggleTooltipContent ? (
                <TooltipContent
                  side="top"
                  align={workspaceToolsOpen ? "center" : "end"}
                  sideOffset={4}
                >
                  {workspaceToggleTooltipContent}
                </TooltipContent>
              ) : null}
            </Tooltip>
          ) : null}
        </div>
      ) : null}
      {afterToolbar}
    </div>
  );
}
