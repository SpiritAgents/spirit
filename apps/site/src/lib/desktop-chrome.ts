import { cn } from "@/lib/utils";
import { FONT_WEIGHT_NORMAL } from "@/lib/typography";

/**
 * Instant hover fill — exclude background-color from transitions (thread-sidebar precedent).
 * Keeps existing hover:bg-* overlays; only removes bg fade in/out on hover.
 */
export const instantHoverMotionClass = "!transition-[opacity,transform,box-shadow] duration-150";

/** Sidebar shell / top-bar slot width transition, aligned with ThreadSidebarShell */
export const DESKTOP_SHELL_LAYOUT_TRANSITION =
  "transition-[width,margin,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none motion-reduce:duration-0";

/** Top-bar default text/icon color, aligned with the sidebar `sidebarItemDefaultTextClass` */
export const DESKTOP_CHROME_MUTED_TEXT = "text-chrome-label";

/** Top-bar hover/focus/current-item text color, aligned with the sidebar `sidebarItemActiveTextClass` */
export const DESKTOP_CHROME_ACTIVE_TEXT = "text-chrome-emphasis";

/** ghost defaults to bg-muted when aria-expanded; top-bar icon buttons need a fully transparent background */
export const DESKTOP_CHROME_TOGGLE_ICON_BTN = cn(
  "electron-no-drag size-7 shrink-0 bg-transparent",
  DESKTOP_CHROME_MUTED_TEXT,
  "hover:bg-foreground/[0.06] hover:text-chrome-emphasis focus-visible:bg-foreground/[0.06] focus-visible:text-chrome-emphasis",
  "dark:hover:bg-white/[0.06] dark:focus-visible:bg-white/[0.06]",
  "aria-expanded:bg-transparent dark:aria-expanded:bg-transparent aria-expanded:text-chrome-label",
  "aria-expanded:hover:bg-foreground/[0.06] aria-expanded:hover:text-chrome-emphasis dark:aria-expanded:hover:bg-white/[0.06]",
  "[&_svg]:size-3.5",
  instantHoverMotionClass,
);

export const DESKTOP_OVERLAY_LIST_ITEM = "px-2 py-1.5";

/** Single-line action at the bottom of a long list (add workspace etc.); density matches LIST, not the Dropdown SHORT default */
export const DESKTOP_OVERLAY_LIST_ACTION_ITEM = "px-2 py-1.5 text-xs text-popover-foreground";

export const DESKTOP_OVERLAY_LIST_ITEM_PRIMARY = `truncate text-xs ${FONT_WEIGHT_NORMAL} text-popover-foreground`;

/** Draggable lower bound: the default width matches it so the first open is more compact */
export const THREAD_SIDEBAR_MIN_WIDTH_PX = 200;

/** Draggable upper bound: only slightly wider than the default (do not use a large viewport ratio for the right tool area) */
const THREAD_SIDEBAR_MAX_WIDTH_PX = 288;

const THREAD_SIDEBAR_VIEWPORT_MAX_RATIO = 0.4;

export function computeThreadSidebarMaxWidthPx(): number {
  if (typeof window === "undefined") {
    return THREAD_SIDEBAR_MAX_WIDTH_PX;
  }
  // The viewport ratio only shrinks the drag-time upper bound; never let it drop
  // below the minimum width, or every clamp caller would compress the sidebar
  // under its own floor on narrow windows.
  return Math.max(
    THREAD_SIDEBAR_MIN_WIDTH_PX,
    Math.min(
      THREAD_SIDEBAR_MAX_WIDTH_PX,
      Math.round(window.innerWidth * THREAD_SIDEBAR_VIEWPORT_MAX_RATIO),
    ),
  );
}

export function threadSidebarShellWidth(open: boolean, widthPx: number): string {
  return open ? `${widthPx}px` : "0px";
}

/** In-browser nested hero preview: narrower session rail for compact typography. */
export const NESTED_THREAD_SIDEBAR_MIN_WIDTH_PX = 152;
export const NESTED_THREAD_SIDEBAR_WIDTH_PX = 168;
export const NESTED_THREAD_SIDEBAR_MAX_WIDTH_PX = 192;
