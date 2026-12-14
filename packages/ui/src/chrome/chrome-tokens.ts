import { instantHoverMotionClass } from "../chrome.js";
import { cn } from "../cn.js";
import { FONT_WEIGHT_NORMAL } from "../typography.js";

/** Sidebar session names, group labels, and breadcrumb labels. */
export const DESKTOP_SIDEBAR_TEXT_CLASS = cn("text-xs", FONT_WEIGHT_NORMAL);

/** Sidebar shell / title-bar slot width transition, consistent with ThreadSidebarShell. */
export const DESKTOP_SHELL_LAYOUT_TRANSITION =
  "transition-[width,margin,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none motion-reduce:duration-0";

/** Keep resize feedback on the hairline, leaving the wider hit target transparent. */
export const DESKTOP_SPLIT_LINE_HIGHLIGHT_CLASS =
  "transition-colors group-hover:bg-border/55 group-focus-visible:bg-border/55";

/** Pane split line on a solid surface (session sidebar Off, workspace tools). */
export const DESKTOP_PANE_SPLIT_LINE_CLASS = cn("bg-border/40", DESKTOP_SPLIT_LINE_HIGHLIGHT_CLASS);

/** Session-sidebar split when only the sidebar is translucent against a solid main. */
export const DESKTOP_SIDEBAR_ONLY_SPLIT_LINE_CLASS =
  "bg-border/55 transition-colors group-hover:bg-border/70 group-focus-visible:bg-border/70";

/** Session-sidebar split in All-mode translucency (hairline on tinted surfaces). */
export const DESKTOP_ALL_TRANSLUCENCY_SPLIT_LINE_CLASS =
  "bg-black/5 transition-colors group-hover:bg-black/10 group-focus-visible:bg-black/10 dark:bg-white/5 dark:group-hover:bg-white/9 dark:group-focus-visible:bg-white/9";

/** Sidebar: a light tint under translucency so the system material stays legible. */
export const DESKTOP_TRANSLUCENCY_SIDEBAR_TINT_CLASS = "bg-background/45";

/** Default title-bar text/icon color, aligned with the sidebar's `sidebarItemDefaultTextClass`. */
export const DESKTOP_CHROME_MUTED_TEXT = "text-chrome-label";

/** Title-bar hover/focus/current-item text color, aligned with the sidebar's `sidebarItemActiveTextClass`. */
export const DESKTOP_CHROME_ACTIVE_TEXT = "text-chrome-emphasis";

/** Inline session-title rename input: ghost, borderless, text color matches the sidebar/title-bar session name. */
export const SESSION_TITLE_RENAME_INPUT_CLASS = cn(
  "min-w-0 rounded-none border-0 bg-transparent p-0 shadow-none outline-none ring-0 focus-visible:ring-0",
  DESKTOP_SIDEBAR_TEXT_CLASS,
  DESKTOP_CHROME_MUTED_TEXT,
);

/** Title-bar session title hover: only the text color brightens, no translucent underlay. */
export const DESKTOP_SESSION_TITLE_HOVER_CLASS = cn(
  "hover:!text-chrome-emphasis focus-visible:!text-chrome-emphasis",
  instantHoverMotionClass,
);

/** Ghost expanded uses `--canvas-hover`; title-bar icon buttons stay transparent until hover. */
export const DESKTOP_CHROME_TOGGLE_ICON_BTN = cn(
  "electron-no-drag size-7 shrink-0 bg-transparent",
  DESKTOP_CHROME_MUTED_TEXT,
  "hover:bg-canvas-hover hover:text-chrome-emphasis focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
  "aria-expanded:bg-transparent aria-expanded:text-chrome-label",
  "aria-expanded:hover:bg-canvas-hover aria-expanded:hover:text-chrome-emphasis",
  "[&_svg]:size-3.5",
  instantHoverMotionClass,
);

/** Draggable lower bound: the default width matches it so first open is compact. */
export const THREAD_SIDEBAR_MIN_WIDTH_PX = 200;

/** Draggable upper bound: slightly wider than default. */
export const THREAD_SIDEBAR_MAX_WIDTH_PX = 288;

const THREAD_SIDEBAR_VIEWPORT_MAX_RATIO = 0.4;

export function computeThreadSidebarMaxWidthPx(): number {
  if (typeof window === "undefined") {
    return THREAD_SIDEBAR_MAX_WIDTH_PX;
  }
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
