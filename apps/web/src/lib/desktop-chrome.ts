import { DESKTOP_OVERLAY_ITEM_PRIMARY_CLASS } from "@/lib/desktop-typography";
import { DESKTOP_OVERLAY_LIGHT_SHADOW } from "@/lib/desktop-translucency-surface";
import { cn } from "@spiritagent/ui/cn";
import { DESKTOP_CHROME_TOGGLE_ICON_BTN } from "@spiritagent/ui/chrome/chrome-tokens";

export {
  DESKTOP_GHOST_MENU_TRIGGER,
  DESKTOP_SETTINGS_CARD_SURFACE,
  DESKTOP_SETTINGS_INSET_DIVIDER,
  DESKTOP_SETTINGS_INSET_DIVIDERS,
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
  SESSION_TITLE_RENAME_INPUT_CLASS,
  THREAD_SIDEBAR_MIN_WIDTH_PX,
  computeThreadSidebarMaxWidthPx,
  threadSidebarShellWidth,
} from "@spiritagent/ui/chrome/chrome-tokens";

export {
  DESKTOP_COMPOSER_EDGE,
  DESKTOP_ELEVATION_SHADOW_SM,
} from "@/lib/desktop-translucency-surface";

/**
 * Instant hover fill and focus ring — background-color and focus box-shadow do not transition.
 * Keeps existing hover:bg-* overlays and opacity/transform motion.
 */
export const instantHoverMotionClass = "!transition-[opacity,transform] duration-150";

/** Translucent hover underlay; background-color does not participate in transitions (text color changes excluded) */
export const DESKTOP_INSTANT_HOVER_OVERLAY = cn(
  "bg-transparent hover:!bg-canvas-hover",
  "aria-expanded:!bg-canvas-hover",
  instantHoverMotionClass,
);

/** In-place item highlight (Read File tool card): brighten text/icons, no wash overlay */
export const DESKTOP_ITEM_HIGHLIGHT = cn(
  "hover:brightness-[0.76] focus-visible:brightness-[0.76] data-[pointer-hover]:brightness-[0.76]",
  "dark:hover:brightness-[1.24] dark:focus-visible:brightness-[1.24] dark:data-[pointer-hover]:brightness-[1.24]",
);

/** Minimum height for right-panel section headers (Files toolbar, Git Changes/History bar). */
export const DESKTOP_SHELL_SECTION_HEADER_MIN_HEIGHT_CLASS = "min-h-10";

/** File-sidebar toolbar toggle icon: text color aligned with the conversation area's Thought (text-muted-foreground) */
export const DESKTOP_FILES_EXPLORER_TOOLBAR_ICON_BTN = cn(
  DESKTOP_CHROME_TOGGLE_ICON_BTN,
  "text-muted-foreground hover:text-muted-foreground focus-visible:text-muted-foreground aria-expanded:text-muted-foreground aria-pressed:text-muted-foreground",
);

/** Primary button of the Git changes area (ButtonGroup segment, paired with `size="xs"`); `border-r-0` prevents the transparent right border from stacking on the divider and looking too thick */
export {
  DESKTOP_GIT_ACTION_BTN,
  DESKTOP_GIT_ACTION_SPLIT,
  DESKTOP_GIT_ACTION_MENU_TRIGGER,
} from "@spiritagent/ui/chrome";

/**
 * Overlay menu density: uniformly use the LIST density (text-xs / py-2), aligned with the
 * model / workspace pickers.
 * The SHORT series is kept only for local cases that still need text-sm density.
 */

/** Overlay shadow: light-mode diffuse + dark-mode keeps md */
const DESKTOP_OVERLAY_SHADOW = cn(DESKTOP_OVERLAY_LIGHT_SHADOW, "dark:shadow-md");

/** Overlay panel edge: 80% `--border` in light, 60% in dark */
const DESKTOP_OVERLAY_EDGE = "border border-border/80 dark:border-border/60";

/** Ctrl+P / Ctrl+Shift+P command palette list icons and titles: slightly muted in light mode, brightened in dark mode */
export const DESKTOP_COMMAND_PALETTE_ITEM_TONE = "opacity-70 dark:opacity-90";

/** Ctrl+P / Ctrl+Shift+P command palette list row: uniform row height so single-line titles don't look cramped */
export const DESKTOP_COMMAND_PALETTE_ITEM_CLASS = cn(
  "min-h-9 min-w-0 cursor-pointer py-2 [&>svg:last-child]:hidden",
  instantHoverMotionClass,
);

export const DESKTOP_OVERLAY_SHORT_LIST_PADDING = "p-1";

/** Compact overlay menu floor (approval / schedule Dropdown, Context Menu) */
export const DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH = "min-w-[8.5rem]";

/** Long list: disable the base class overflow-y-auto so the inner ScrollArea owns scrolling exclusively */
export const DESKTOP_OVERLAY_LIST_CONTENT = "max-h-none overflow-hidden p-0 text-xs";

export const DESKTOP_OVERLAY_LIST_SHELL = cn("min-w-0 rounded-lg ring-0", DESKTOP_OVERLAY_SHADOW);

/** Dropdown primitive: long-list shell + popover face (density aligned with the model / workspace pickers) */
export const DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE = cn(
  DESKTOP_OVERLAY_LIST_SHELL,
  DESKTOP_OVERLAY_EDGE,
  "bg-popover p-0 text-xs text-popover-foreground backdrop-blur-sm",
);

export const DESKTOP_OVERLAY_LIST_WIDTH =
  "w-max min-w-[max(11rem,var(--radix-dropdown-menu-trigger-width))] max-w-[min(14rem,calc(100vw-1.25rem))]";

export const DESKTOP_OVERLAY_LIST_FILTER_HEADER =
  "shrink-0 border-b border-outline-border p-1 pr-1.5";

/** Canvas All-mode see-through fill (outline controls + cards). Light /30, dark /10 via `--content-translucent-fill`. Portaled overlays sit outside the marker and stay solid. */
export const DESKTOP_CONTENT_TRANSLUCENT_FILL = "content-translucent:bg-content-translucent-fill";

/** Outline rest border (Input, Outline button, item cards) */
export const DESKTOP_OUTLINE_BORDER = "border border-outline-border transition-none";

const DESKTOP_OUTLINE_BORDER_HOVER = "hover:border-outline-border-hover";
export const DESKTOP_OUTLINE_FILL_HOVER = "hover:bg-outline-fill";

/** Hover: wash + `--outline-border-hover` so the edge stays readable */
const DESKTOP_OUTLINE_HOVER = cn(DESKTOP_OUTLINE_BORDER_HOVER, DESKTOP_OUTLINE_FILL_HOVER);

/** Keyboard focus: shared translucent ring without the pointer hover wash. */
const DESKTOP_OUTLINE_FOCUSED = "focus-visible:ring-2 focus-visible:ring-ring/50";

/** Bordered item card face (marketplace / automations); see-through under All-mode translucency on the canvas */
export const DESKTOP_ITEM_CARD_SURFACE = cn(
  "rounded-lg bg-background/80",
  DESKTOP_CONTENT_TRANSLUCENT_FILL,
  DESKTOP_OUTLINE_BORDER,
);

/** Grouped canvas card (settings sections, dream graph). */
export const DESKTOP_CANVAS_CARD_SURFACE = cn(
  "rounded-lg border border-border/40 bg-background/80",
  DESKTOP_CONTENT_TRANSLUCENT_FILL,
);

export const DESKTOP_ITEM_CARD_HOVER_BORDER = DESKTOP_OUTLINE_BORDER_HOVER;

/** Select trigger: slightly smaller ring, consistent with the shadcn Select default */
const DESKTOP_OUTLINE_FOCUS_VISIBLE_SELECT = "focus-visible:ring-2 focus-visible:ring-ring/50";

/** Thin-border shell for text inputs/areas, inner field without ring. No hover/focus brightening anywhere: the text cursor already signals the input state. Under All-mode translucency the background turns see-through on the canvas (app-shell marker); portaled overlays (dialogs, menus) live outside the marker and stay solid. */
export const DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL = cn(
  "overflow-hidden rounded-md bg-background",
  DESKTOP_CONTENT_TRANSLUCENT_FILL,
  DESKTOP_OUTLINE_BORDER,
);

export const DESKTOP_OVERLAY_LIST_FILTER_INPUT =
  "h-7 min-h-7 w-full min-w-0 rounded-none border-0 bg-transparent px-2 py-1.5 text-xs shadow-none";

/** ghost: transparent background consistent with popover; overrides the Input base class rest/hover/focus fill */
export const DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST = cn(
  DESKTOP_OVERLAY_LIST_FILTER_INPUT,
  "rounded-md !bg-transparent hover:!bg-transparent focus:!bg-transparent focus-visible:!bg-transparent dark:!bg-transparent",
);

/** Standard form input: consistent with the PendingApprovalCard guided input (h-8) */
export const DESKTOP_FORM_INPUT_SHELL = DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL;

export const DESKTOP_FORM_INPUT_INNER =
  "h-8 w-full min-w-0 rounded-none border-0 bg-transparent px-2.5 py-1 text-sm shadow-none dark:bg-transparent";

export const DESKTOP_FORM_TEXTAREA_INNER =
  "min-h-8 w-full min-w-0 flex-1 resize-none rounded-none border-0 bg-transparent px-2.5 py-2 text-[0.8rem] leading-4 shadow-none dark:bg-transparent";

/** Select / custom trigger placed inside DESKTOP_FORM_INPUT_SHELL */
export const DESKTOP_FORM_FIELD_TRIGGER_INNER =
  "h-8 min-h-8 w-full rounded-none border-0 bg-transparent px-2.5 shadow-none focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent";

/** Root and viewport share max-h: constraining only the viewport lets Root grow with content and distorts the h-full scrollbar track */
export const DESKTOP_OVERLAY_LIST_SCROLL_AREA =
  "max-h-[min(17rem,var(--radix-dropdown-menu-content-available-height))] [&>[data-radix-scroll-area-viewport]]:max-h-[min(17rem,var(--radix-dropdown-menu-content-available-height))] [&>[data-radix-scroll-area-viewport]]:overscroll-contain";

export const DESKTOP_OVERLAY_LIST_LIST_PADDING = "p-1 pr-1.5";

export const DESKTOP_OVERLAY_LIST_LIST_GAP = "gap-0.5";

export const DESKTOP_OVERLAY_LIST_ITEM = "px-2 py-1.5";

/** Selected row fill: same wash as overlay item hover (`--overlay-hover`) */
export const DESKTOP_OVERLAY_LIST_ITEM_SELECTED =
  "bg-overlay-hover text-accent-foreground [&_svg]:text-inherit [&_[data-slot$='-shortcut']]:text-inherit [&_[data-slot='kbd']]:text-inherit";

/** Standalone bordered Select trigger (settings pages, etc.) */
export const DESKTOP_SELECT_TRIGGER = cn(
  // content-translucent: canvas-only see-through tint under All-mode translucency
  // (app-shell marker); hover/focus highlights still win over it.
  "flex h-8 min-h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md bg-background px-2.5 py-1 text-sm outline-none",
  DESKTOP_CONTENT_TRANSLUCENT_FILL,
  DESKTOP_OUTLINE_BORDER,
  DESKTOP_OUTLINE_HOVER,
  DESKTOP_OUTLINE_FOCUSED,
  DESKTOP_OUTLINE_FOCUS_VISIBLE_SELECT,
  "disabled:cursor-default disabled:opacity-50",
  "data-placeholder:text-foreground-subtle [&>span]:inline-flex [&>span]:items-center [&>span]:gap-1.5 [&>span]:truncate",
);

/** Single-line action at the bottom of a long list (add workspace, etc.); density aligned with LIST rather than the Dropdown default SHORT */
export const DESKTOP_OVERLAY_LIST_ACTION_ITEM = "px-2 py-1.5 text-xs text-popover-foreground";

export const DESKTOP_OVERLAY_LIST_ITEM_PRIMARY = DESKTOP_OVERLAY_ITEM_PRIMARY_CLASS;

export const DESKTOP_OVERLAY_LIST_ITEM_SECONDARY = "truncate text-[11px] text-muted-foreground";

export const DESKTOP_OVERLAY_LIST_SUB_TRIGGER = "items-center gap-1.5 px-2.5 py-1.5 pr-2 text-xs";

/** Prevents the wheel from propagating to the conversation/list behind the overlay */
export function stopOverlayScrollPropagation(event: { stopPropagation(): void }): void {
  event.stopPropagation();
}
