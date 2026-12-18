import type { CSSProperties } from "react";

import { DESKTOP_INSET_SURFACE } from "../chrome.js";
import { cn } from "../cn.js";

export const SIDEBAR_SCROLL_EDGE_FADE_PX = 32;

export const sidebarRowSurfaceClass = cn(
  DESKTOP_INSET_SURFACE,
  "border-0 !bg-transparent hover:!bg-transparent aria-expanded:!bg-transparent",
  "focus-visible:ring-0 focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50",
);

export const sidebarSectionHeaderTriggerClass = cn(
  DESKTOP_INSET_SURFACE,
  "group flex w-full min-w-0 items-center overflow-hidden rounded-md px-2.5 py-1 text-start text-[0.65rem] text-chrome-secondary-label outline-none",
  "focus-visible:ring-0 focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50",
);

export const sidebarSectionChevronClass =
  "hidden size-3 shrink-0 text-muted-foreground/55 transition-transform duration-150 group-hover:inline-flex group-focus-visible:inline-flex";

export const sidebarItemShortcutClass =
  "ms-auto hidden text-[0.65rem] text-chrome-secondary-label group-hover:inline group-focus-visible:inline";

export const sidebarInteractionMotionClass = "!transition-[opacity,transform] duration-150";

export const sidebarItemDefaultTextClass = "text-chrome-label";

export const sidebarItemActiveTextClass = "!text-chrome-emphasis";

export const sidebarMenuHoverClass = cn(
  sidebarRowSurfaceClass,
  "hover:before:!bg-canvas-hover hover:!text-chrome-emphasis",
);

export const sidebarMenuSelectedClass = cn(
  sidebarRowSurfaceClass,
  "before:!bg-canvas-hover hover:before:!bg-canvas-hover",
  sidebarItemActiveTextClass,
  "hover:!text-chrome-emphasis",
);

const sidebarRowRenamingClass = cn(sidebarRowSurfaceClass, "before:!bg-canvas-hover");

export const SIDEBAR_SCROLL_EDGE_THRESHOLD_PX = 1;

export type SidebarScrollEdgeFades = {
  top: boolean;
  bottom: boolean;
};

export function readSidebarScrollEdgeFades(viewport: HTMLElement): SidebarScrollEdgeFades {
  const { scrollTop, scrollHeight, clientHeight } = viewport;
  return {
    top: scrollTop > SIDEBAR_SCROLL_EDGE_THRESHOLD_PX,
    bottom: scrollTop + clientHeight < scrollHeight - SIDEBAR_SCROLL_EDGE_THRESHOLD_PX,
  };
}

const SIDEBAR_SCROLL_MASK = `linear-gradient(to bottom, rgb(0 0 0 / var(--chrome-mask-top-alpha)) 0, black ${SIDEBAR_SCROLL_EDGE_FADE_PX}px, black calc(100% - ${SIDEBAR_SCROLL_EDGE_FADE_PX}px), rgb(0 0 0 / var(--chrome-mask-bottom-alpha)) 100%)`;

export function sidebarScrollAreaMaskStyle(top: boolean, bottom: boolean): CSSProperties {
  return {
    "--chrome-mask-top-alpha": top ? "0" : "1",
    "--chrome-mask-bottom-alpha": bottom ? "0" : "1",
    maskImage: SIDEBAR_SCROLL_MASK,
    WebkitMaskImage: SIDEBAR_SCROLL_MASK,
    transition: "--chrome-mask-top-alpha 150ms, --chrome-mask-bottom-alpha 150ms",
  } as CSSProperties;
}

export function sidebarItemHoverClass(_translucency?: boolean): string {
  return sidebarMenuHoverClass;
}

export function sidebarItemSelectedClass(_translucency?: boolean): string {
  return sidebarMenuSelectedClass;
}

export function sidebarNavButtonVariant(_translucency?: boolean, _selected?: boolean): "ghost" {
  return "ghost";
}

export function sessionRowSelectedClass(_translucency?: boolean): string {
  return sidebarMenuSelectedClass;
}

export function sessionRowHoverClass(_translucency?: boolean): string {
  return sidebarMenuHoverClass;
}

export function sessionRowRenamingClass(_translucency?: boolean): string {
  return sidebarRowRenamingClass;
}
