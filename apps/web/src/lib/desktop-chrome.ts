import {
  DESKTOP_CONTENT_TRANSLUCENT_FILL,
  DESKTOP_FORM_INPUT_SHELL,
  instantHoverMotionClass,
} from "@spiritagent/ui/chrome";
import { cn } from "@spiritagent/ui/cn";
import { DESKTOP_CHROME_TOGGLE_ICON_BTN } from "@spiritagent/ui/chrome/chrome-tokens";

export {
  DESKTOP_CONTENT_TRANSLUCENT_FILL,
  DESKTOP_FORM_INPUT_INNER,
  DESKTOP_FORM_INPUT_SHELL,
  DESKTOP_GHOST_MENU_TRIGGER,
  DESKTOP_GIT_ACTION_BTN,
  DESKTOP_GIT_ACTION_MENU_TRIGGER,
  DESKTOP_GIT_ACTION_SPLIT,
  DESKTOP_INSET_SURFACE,
  DESKTOP_INSET_SURFACE_FLUSH,
  DESKTOP_OUTLINE_BORDER,
  DESKTOP_OUTLINE_FILL_HOVER,
  DESKTOP_OVERLAY_LIST_ACTION_ITEM,
  DESKTOP_OVERLAY_LIST_CONTENT,
  DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE,
  DESKTOP_OVERLAY_LIST_FILTER_HEADER,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL,
  DESKTOP_OVERLAY_LIST_ITEM,
  DESKTOP_OVERLAY_LIST_ITEM_FOCUS,
  DESKTOP_OVERLAY_LIST_ITEM_PRIMARY,
  DESKTOP_OVERLAY_LIST_ITEM_SECONDARY,
  DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
  DESKTOP_OVERLAY_LIST_LIST_PADDING,
  DESKTOP_OVERLAY_LIST_SCROLL_AREA,
  DESKTOP_OVERLAY_LIST_SHELL,
  DESKTOP_OVERLAY_LIST_SUB_TRIGGER,
  DESKTOP_OVERLAY_LIST_WIDTH,
  DESKTOP_OVERLAY_MENU_SEPARATOR,
  DESKTOP_OVERLAY_SHORT_LIST_PADDING,
  DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH,
  DESKTOP_SELECT_TRIGGER,
  DESKTOP_SETTINGS_CARD_SURFACE,
  DESKTOP_SETTINGS_INSET_DIVIDER,
  DESKTOP_SETTINGS_INSET_DIVIDERS,
  instantHoverMotionClass,
  stopOverlayScrollPropagation,
} from "@spiritagent/ui/chrome";

export {
  DESKTOP_ALL_TRANSLUCENCY_SPLIT_LINE_CLASS,
  DESKTOP_CHROME_ACTIVE_TEXT,
  DESKTOP_CHROME_MUTED_TEXT,
  DESKTOP_CHROME_TOGGLE_ICON_BTN,
  DESKTOP_PANE_SPLIT_LINE_CLASS,
  DESKTOP_SESSION_TITLE_HOVER_CLASS,
  DESKTOP_SHELL_LAYOUT_TRANSITION,
  DESKTOP_SIDEBAR_ONLY_SPLIT_LINE_CLASS,
  DESKTOP_SPLIT_LINE_HIGHLIGHT_CLASS,
  SESSION_TITLE_RENAME_INPUT_CLASS,
  THREAD_SIDEBAR_MIN_WIDTH_PX,
  computeThreadSidebarMaxWidthPx,
  threadSidebarShellWidth,
} from "@spiritagent/ui/chrome/chrome-tokens";

export {
  DESKTOP_COMPOSER_EDGE,
  DESKTOP_ELEVATION_SHADOW_SM,
} from "@/lib/desktop-translucency-surface";

export const DESKTOP_INSTANT_HOVER_OVERLAY = cn(
  "bg-transparent hover:!bg-canvas-hover",
  "aria-expanded:!bg-canvas-hover",
  instantHoverMotionClass,
);

export const DESKTOP_ITEM_HIGHLIGHT = cn(
  "hover:brightness-[0.76] focus-visible:brightness-[0.76] data-[pointer-hover]:brightness-[0.76]",
  "dark:hover:brightness-[1.24] dark:focus-visible:brightness-[1.24] dark:data-[pointer-hover]:brightness-[1.24]",
);

export const DESKTOP_SHELL_SECTION_HEADER_MIN_HEIGHT_CLASS = "min-h-10";

export const DESKTOP_FILES_EXPLORER_TOOLBAR_ICON_BTN = cn(
  DESKTOP_CHROME_TOGGLE_ICON_BTN,
  "text-muted-foreground hover:text-muted-foreground focus-visible:text-muted-foreground aria-expanded:text-muted-foreground aria-pressed:text-muted-foreground",
);

export const DESKTOP_COMMAND_PALETTE_ITEM_TONE = "opacity-70 dark:opacity-90";

/** Ctrl+P / Ctrl+Shift+P command palette list row: 36px visual min-height and 8px visual vertical padding inside the 1px inset surface */
export const DESKTOP_COMMAND_PALETTE_ITEM_CLASS = cn(
  "min-h-[38px] min-w-0 cursor-pointer py-[9px] [&>svg:last-child]:hidden",
  instantHoverMotionClass,
);

export const DESKTOP_CANVAS_CARD_SURFACE = cn(
  "rounded-lg border border-border/40 bg-background/80",
  DESKTOP_CONTENT_TRANSLUCENT_FILL,
);

export const DESKTOP_FORM_TEXTAREA_INNER =
  "min-h-8 w-full min-w-0 flex-1 resize-none rounded-none border-0 bg-transparent px-2.5 py-2 text-[0.8rem] leading-4 shadow-none dark:bg-transparent";

/** Select and menu triggers have no caret, so the shell provides their focus indicator. */
export const DESKTOP_FORM_FIELD_TRIGGER_SHELL = cn(
  DESKTOP_FORM_INPUT_SHELL,
  "has-[:focus-visible]:border-outline-border-hover has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50",
  "has-[[aria-invalid=true]:focus-visible]:border-destructive",
);

export const DESKTOP_FORM_FIELD_TRIGGER_INNER =
  "h-8 min-h-8 w-full rounded-none border-0 bg-transparent px-2.5 shadow-none focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent";
