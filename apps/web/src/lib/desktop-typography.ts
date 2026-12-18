import { cn } from "@spiritagent/ui/cn";

export {
  DESKTOP_MENU_TRIGGER_TEXT_CLASS,
  DESKTOP_PAGE_TITLE_CLASS,
  FONT_WEIGHT_MEDIUM,
} from "@spiritagent/ui/chrome/chrome-tokens";

export const FONT_WEIGHT_NORMAL = "font-normal";

export const DESKTOP_SETTINGS_LABEL_CLASS = cn("text-sm", FONT_WEIGHT_NORMAL, "text-foreground");

export const DESKTOP_SIDEBAR_TEXT_CLASS = cn("text-xs", FONT_WEIGHT_NORMAL);

export const DESKTOP_OVERLAY_ITEM_PRIMARY_CLASS = cn(
  "truncate text-xs",
  FONT_WEIGHT_NORMAL,
  "text-popover-foreground",
);

export const DESKTOP_LIST_ITEM_PRIMARY_CLASS = cn("text-sm", FONT_WEIGHT_NORMAL, "text-foreground");

export const DESKTOP_EDITOR_TAB_CLASS = cn(
  "rounded-md px-2.5 text-xs",
  FONT_WEIGHT_NORMAL,
  "transition-colors",
);
