import { instantHoverMotionClass } from "../chrome.js";
import { cn } from "../cn.js";
import { FONT_WEIGHT_MEDIUM, FONT_WEIGHT_NORMAL } from "../typography.js";

export { DESKTOP_MENU_TRIGGER_TEXT_CLASS, FONT_WEIGHT_MEDIUM } from "../typography.js";

export const DESKTOP_PAGE_TITLE_CLASS = cn(
  "text-xl",
  FONT_WEIGHT_MEDIUM,
  "tracking-tight text-foreground",
);

/** An embedded page shares the host's window width even when its frame excludes the sidebar. */
export const DESKTOP_PAGE_MAX_WIDTH =
  "max-w-[min(calc(var(--spirit-page-window-width,100vw)*0.9),48.5rem)]";
export const DESKTOP_PAGE_GUTTER_X = "px-4 sm:px-5";

export const DESKTOP_SIDEBAR_TEXT_CLASS = cn("text-xs", FONT_WEIGHT_NORMAL);

/** Sidebar shell / title-bar slot width transition, consistent with ThreadSidebarShell. */
export const DESKTOP_SHELL_LAYOUT_TRANSITION =
  "transition-[width,margin,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none motion-reduce:duration-0";

/** Keep resize feedback on the hairline, leaving the wider hit target transparent. */
export const DESKTOP_SPLIT_LINE_HIGHLIGHT_CLASS =
  "transition-colors group-hover:bg-border/55 group-focus-visible:bg-border/55";

export const DESKTOP_PANE_SPLIT_LINE_CLASS = cn("bg-border/40", DESKTOP_SPLIT_LINE_HIGHLIGHT_CLASS);

export const DESKTOP_SIDEBAR_ONLY_SPLIT_LINE_CLASS =
  "bg-border/55 transition-colors group-hover:bg-border/70 group-focus-visible:bg-border/70";

export const DESKTOP_ALL_TRANSLUCENCY_SPLIT_LINE_CLASS =
  "bg-black/5 transition-colors group-hover:bg-black/10 group-focus-visible:bg-black/10 dark:bg-white/5 dark:group-hover:bg-white/9 dark:group-focus-visible:bg-white/9";

export const DESKTOP_TRANSLUCENCY_SIDEBAR_TINT_CLASS = "bg-background/45";

export const DESKTOP_CHROME_MUTED_TEXT = "text-chrome-label";

export const DESKTOP_CHROME_ACTIVE_TEXT = "text-chrome-emphasis";

export const SESSION_TITLE_RENAME_INPUT_CLASS = cn(
  "min-w-0 rounded-none border-0 bg-transparent p-0 shadow-none outline-none ring-0 focus-visible:ring-0",
  DESKTOP_SIDEBAR_TEXT_CLASS,
  DESKTOP_CHROME_MUTED_TEXT,
);

export const DESKTOP_SESSION_TITLE_HOVER_CLASS = cn(
  "hover:!text-chrome-emphasis focus-visible:!text-chrome-emphasis",
  instantHoverMotionClass,
);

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
