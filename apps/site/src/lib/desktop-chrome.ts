export {
  DESKTOP_OVERLAY_LIST_ITEM,
  DESKTOP_OVERLAY_LIST_ITEM_PRIMARY,
  instantHoverMotionClass,
} from "@spiritagent/ui/chrome";
export {
  DESKTOP_ALL_TRANSLUCENCY_SPLIT_LINE_CLASS,
  DESKTOP_CHROME_ACTIVE_TEXT,
  DESKTOP_CHROME_MUTED_TEXT,
  DESKTOP_CHROME_TOGGLE_ICON_BTN,
  DESKTOP_PANE_SPLIT_LINE_CLASS,
  DESKTOP_SHELL_LAYOUT_TRANSITION,
  DESKTOP_SIDEBAR_ONLY_SPLIT_LINE_CLASS,
  DESKTOP_TRANSLUCENCY_SIDEBAR_TINT_CLASS,
  THREAD_SIDEBAR_MIN_WIDTH_PX,
  computeThreadSidebarMaxWidthPx,
  threadSidebarShellWidth,
} from "@spiritagent/ui/chrome/chrome-tokens";

/** Single-line action at the bottom of a long list (add workspace, etc.). */
export const DESKTOP_OVERLAY_LIST_ACTION_ITEM = "px-2 py-1.5 text-xs text-popover-foreground";

/** In-browser nested hero preview: narrower session rail for compact typography. */
export const NESTED_THREAD_SIDEBAR_MIN_WIDTH_PX = 152;
export const NESTED_THREAD_SIDEBAR_WIDTH_PX = 168;
export const NESTED_THREAD_SIDEBAR_MAX_WIDTH_PX = 192;
