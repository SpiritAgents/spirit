// Desktop chrome class recipes used by shared primitives. Token values live in
// theme.css; these strings are the visual source (desktop outline / hover / overlay).

import { cn } from "./cn.js";

export const instantHoverMotionClass = "!transition-[opacity,transform] duration-150";

export const DESKTOP_CONTENT_TRANSLUCENT_FILL = "content-translucent:bg-content-translucent-fill";

export const DESKTOP_OUTLINE_FILL = "bg-outline-fill";

export const DESKTOP_OUTLINE_BORDER = "border border-outline-border transition-none";

export const DESKTOP_OUTLINE_BORDER_HOVER = "hover:border-outline-border-hover";

export const DESKTOP_OUTLINE_FILL_HOVER = "hover:bg-outline-fill";

export const DESKTOP_OUTLINE_HOVER = cn(DESKTOP_OUTLINE_BORDER_HOVER, DESKTOP_OUTLINE_FILL_HOVER);

export const DESKTOP_OUTLINE_FOCUSED = "focus-visible:ring-2 focus-visible:ring-ring/50";

export const DESKTOP_OUTLINE_BUTTON_HOVER = cn(DESKTOP_OUTLINE_HOVER, "hover:text-chrome-emphasis");

export const DESKTOP_OUTLINE_BUTTON_FOCUSED = DESKTOP_OUTLINE_FOCUSED;

export const DESKTOP_OUTLINE_BUTTON_EXPANDED =
  "aria-expanded:border-outline-border-hover aria-expanded:bg-outline-fill aria-expanded:text-chrome-emphasis";

export const DESKTOP_OUTLINE_FOCUS_VISIBLE_SELECT =
  "focus-visible:ring-2 focus-visible:ring-ring/50";

export const DESKTOP_ITEM_CARD_SURFACE = cn(
  "rounded-lg bg-background/80",
  DESKTOP_CONTENT_TRANSLUCENT_FILL,
  DESKTOP_OUTLINE_BORDER,
);

export const DESKTOP_CANVAS_CARD_SURFACE = cn(
  "rounded-lg border border-border/40 bg-background/80",
  DESKTOP_CONTENT_TRANSLUCENT_FILL,
);

/** Borderless settings card with contextual control fills on both solid and translucent canvases. */
export const DESKTOP_SETTINGS_CARD_SURFACE = cn(
  "rounded-lg border-0 bg-settings-card-fill",
  "[--canvas-hover:var(--settings-card-control-hover)]",
  "[&_[data-slot=select-trigger]]:bg-content-translucent-fill",
);

/** Settings-row divider aligned to the content gutter rather than the card edge. */
export const DESKTOP_SETTINGS_INSET_DIVIDER = cn(
  "relative after:pointer-events-none after:absolute after:right-4 after:bottom-0 after:left-4",
  "after:border-b after:border-settings-card-divider sm:after:right-5 sm:after:left-5",
);

/** Inset dividers between direct children without shrinking their hover/focus surfaces. */
export const DESKTOP_SETTINGS_INSET_DIVIDERS = cn(
  "[&>*:not(:last-child)]:relative",
  "[&>*:not(:last-child)]:after:pointer-events-none [&>*:not(:last-child)]:after:absolute",
  "[&>*:not(:last-child)]:after:right-4 [&>*:not(:last-child)]:after:bottom-0 [&>*:not(:last-child)]:after:left-4",
  "sm:[&>*:not(:last-child)]:after:right-5 sm:[&>*:not(:last-child)]:after:left-5",
  "[&>*:not(:last-child)]:after:border-b [&>*:not(:last-child)]:after:border-settings-card-divider",
);

export const DESKTOP_OVERLAY_SHADOW = "shadow-[0_2px_20px_-4px_rgb(0_0_0/0.06)] dark:shadow-md";

export const DESKTOP_OVERLAY_SHADOW_LG = "shadow-[0_2px_20px_-4px_rgb(0_0_0/0.06)] dark:shadow-lg";

export const DESKTOP_OVERLAY_EDGE = "border border-border/80 dark:border-border/60";

export const DESKTOP_OVERLAY_LIST_SHELL = cn("min-w-0 rounded-lg ring-0", DESKTOP_OVERLAY_SHADOW);

export const DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE = cn(
  DESKTOP_OVERLAY_LIST_SHELL,
  DESKTOP_OVERLAY_EDGE,
  "bg-popover p-0 text-xs text-popover-foreground backdrop-blur-sm",
);

export const DESKTOP_OVERLAY_LIST_WIDTH =
  "w-max min-w-[max(11rem,var(--radix-dropdown-menu-trigger-width))] max-w-[min(14rem,calc(100vw-1.25rem))]";

export const DESKTOP_OVERLAY_LIST_CONTENT = "max-h-none overflow-hidden p-0 text-xs";

export const DESKTOP_OVERLAY_LIST_FILTER_HEADER =
  "shrink-0 border-b border-outline-border p-1 pr-1.5";

/** Menu rule: inset from the item row so it does not meet the overlay chrome. */
export const DESKTOP_OVERLAY_MENU_SEPARATOR = "mx-1 my-1 h-px bg-outline-border";

export const DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL = cn(
  "overflow-hidden rounded-md bg-background",
  DESKTOP_CONTENT_TRANSLUCENT_FILL,
  DESKTOP_OUTLINE_BORDER,
);

export const DESKTOP_OVERLAY_LIST_FILTER_INPUT =
  "h-7 min-h-7 w-full min-w-0 rounded-none border-0 bg-transparent px-2 py-1.5 text-xs shadow-none";

export const DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST = cn(
  DESKTOP_OVERLAY_LIST_FILTER_INPUT,
  "rounded-md !bg-transparent hover:!bg-transparent focus:!bg-transparent focus-visible:!bg-transparent dark:!bg-transparent",
);

export const DESKTOP_FORM_INPUT_SHELL = DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL;

export const DESKTOP_FORM_INPUT_INNER =
  "h-8 w-full min-w-0 rounded-none border-0 bg-transparent px-2.5 py-1 text-sm shadow-none dark:bg-transparent";

export const DESKTOP_FORM_TEXTAREA_INNER =
  "min-h-9 w-full min-w-0 flex-1 resize-none rounded-none border-0 bg-transparent px-2.5 py-2 text-sm shadow-none dark:bg-transparent";

export const DESKTOP_FORM_FIELD_TRIGGER_INNER =
  "h-8 min-h-8 w-full rounded-none border-0 bg-transparent px-2.5 shadow-none focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent";

export const DESKTOP_OVERLAY_LIST_SCROLL_AREA =
  "max-h-[min(17rem,var(--radix-dropdown-menu-content-available-height))] [&>[data-radix-scroll-area-viewport]]:max-h-[min(17rem,var(--radix-dropdown-menu-content-available-height))] [&>[data-radix-scroll-area-viewport]]:overscroll-contain";

export const DESKTOP_OVERLAY_LIST_WORKSPACE_SCROLL_AREA =
  "flex min-h-0 flex-auto flex-col [&>[data-radix-scroll-area-viewport]]:h-auto [&>[data-radix-scroll-area-viewport]]:min-h-0 [&>[data-radix-scroll-area-viewport]]:flex-auto [&>[data-radix-scroll-area-viewport]]:overscroll-contain";

export const DESKTOP_OVERLAY_LIST_LIST_PADDING = "p-1 pr-1.5";

export const DESKTOP_OVERLAY_LIST_LIST_GAP = "gap-0.5";

export const DESKTOP_OVERLAY_LIST_GROUP_LABEL =
  "px-2 py-1.5 text-[11px] font-normal tracking-wide text-muted-foreground";

/** Ghost Select trigger inside popovers (Effort, etc.): no border wash, keep side padding */
export const DESKTOP_GHOST_SELECT_TRIGGER =
  "min-h-0 w-auto rounded-full border-0 bg-transparent px-2 py-0 text-xs shadow-none hover:border-transparent [&_span]:justify-end [&_svg]:size-3";

/** Detail Popover paired with a long list: label density aligned with DESKTOP_OVERLAY_LIST_* */
export const DESKTOP_OVERLAY_LIST_DETAIL_LABEL = DESKTOP_OVERLAY_LIST_GROUP_LABEL;

export const DESKTOP_OVERLAY_LIST_ITEM = "px-2 py-1.5";

export const DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM_LAYOUT =
  "relative flex w-full cursor-pointer select-none items-center gap-1.5 rounded-sm px-2 py-1.5 text-xs outline-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5";

export const DESKTOP_OVERLAY_LIST_ITEM_FOCUS =
  "focus:bg-overlay-hover focus:text-accent-foreground focus:[&_svg]:text-inherit focus:[&_[data-slot$='-shortcut']]:text-inherit focus:[&_[data-slot='kbd']]:text-inherit";

export const DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM = cn(
  DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM_LAYOUT,
  DESKTOP_OVERLAY_LIST_ITEM_FOCUS,
);

export const DESKTOP_OVERLAY_LIST_ITEM_SELECTED =
  "bg-overlay-hover text-accent-foreground [&_svg]:text-inherit [&_[data-slot$='-shortcut']]:text-inherit [&_[data-slot='kbd']]:text-inherit";

export const DESKTOP_OVERLAY_LIST_ITEM_DESTRUCTIVE =
  "text-destructive [&_svg]:text-destructive [&_[data-slot$='-shortcut']]:text-muted-foreground [&_[data-slot='kbd']]:text-muted-foreground data-[variant=destructive]:focus:[&_[data-slot$='-shortcut']]:text-muted-foreground data-[variant=destructive]:focus:[&_[data-slot='kbd']]:text-muted-foreground";

export const DESKTOP_OVERLAY_LIST_ITEM_DESTRUCTIVE_FOCUS =
  "focus:bg-destructive/10 focus:text-destructive focus:[&_svg]:text-destructive dark:focus:bg-destructive/20";

export const DESKTOP_SELECT_ITEM = cn(
  DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM,
  "pr-8 [&>span:not(.absolute)]:inline-flex [&>span:not(.absolute)]:items-center [&>span:not(.absolute)]:gap-1.5",
);

export const DESKTOP_SELECT_CONTENT = cn(
  DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE,
  "relative z-50 max-h-[min(24rem,var(--radix-select-content-available-height))] overflow-hidden",
);

export const DESKTOP_SELECT_SCROLL_AREA =
  "max-h-[min(24rem,var(--radix-select-content-available-height))] [&>[data-radix-scroll-area-viewport]]:max-h-[min(24rem,var(--radix-select-content-available-height))] [&>[data-radix-scroll-area-viewport]]:overscroll-contain";

export const DESKTOP_SELECT_TRIGGER = cn(
  "flex h-8 min-h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md bg-background px-2.5 py-1 text-sm outline-none",
  DESKTOP_CONTENT_TRANSLUCENT_FILL,
  DESKTOP_OUTLINE_BORDER,
  DESKTOP_OUTLINE_HOVER,
  DESKTOP_OUTLINE_FOCUSED,
  DESKTOP_OUTLINE_FOCUS_VISIBLE_SELECT,
  "disabled:cursor-default disabled:opacity-50",
  "data-placeholder:text-foreground-subtle [&>span]:inline-flex [&>span]:items-center [&>span]:gap-1.5 [&>span]:truncate",
);

export const DESKTOP_SELECT_LABEL = DESKTOP_OVERLAY_LIST_GROUP_LABEL;

export const DESKTOP_OVERLAY_LIST_ACTION_ITEM = "px-2 py-1.5 text-xs text-popover-foreground";

export const DESKTOP_OVERLAY_LIST_ITEM_PRIMARY =
  "truncate text-xs font-normal text-popover-foreground";

export const DESKTOP_OVERLAY_LIST_ITEM_SECONDARY = "truncate text-[11px] text-muted-foreground";

export const DESKTOP_OVERLAY_LIST_SUB_TRIGGER = "items-center gap-1.5 px-2.5 py-1.5 pr-2 text-xs";

export const DESKTOP_OVERLAY_LIST_DETAIL_SURFACE = cn(
  DESKTOP_OVERLAY_LIST_SHELL,
  DESKTOP_OVERLAY_EDGE,
  "bg-popover p-0 text-xs text-popover-foreground backdrop-blur-sm",
);

export const DESKTOP_OVERLAY_LIST_DETAIL_WIDTH =
  "w-max min-w-72 max-w-[min(19rem,calc(100vw-1.25rem))]";

export const DESKTOP_OVERLAY_LIST_WORKSPACE_PANEL =
  "flex max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-[min(24rem,calc(100vw-1.25rem))] max-w-[min(19rem,calc(100vw-1.25rem))] flex-col overflow-hidden p-0 text-xs";

export const DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH = "min-w-[8.5rem]";

export const DESKTOP_OVERLAY_SHORT_LIST_PADDING = "p-1";

export const DESKTOP_OVERLAY_SHORT_LIST_GAP = "gap-0.5";

export const DESKTOP_OVERLAY_SHORT_ITEM = "px-2 py-1.5 text-sm";

export function stopOverlayScrollPropagation(event: { stopPropagation(): void }): void {
  event.stopPropagation();
}

/* ---- Composer surface family (dock cards share these so the group reads as one) ---- */

/** Composer-internal ghost hover: full muted on light; muted wash on dark so it does not flash */
export const DESKTOP_COMPOSER_GHOST_HOVER = cn(
  "hover:bg-muted dark:hover:bg-muted/40",
  "aria-expanded:bg-muted dark:aria-expanded:bg-muted/40",
  "aria-expanded:hover:bg-muted dark:aria-expanded:hover:bg-muted/40",
);

/** Ghost dropdown trigger: pill hover wash with uniform horizontal padding */
export const DESKTOP_GHOST_MENU_TRIGGER = cn(
  "inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-full border-0 bg-transparent px-2 text-left outline-none",
  "hover:bg-canvas-hover aria-expanded:bg-canvas-hover focus-visible:ring-2 focus-visible:ring-ring/50",
  "disabled:pointer-events-none disabled:opacity-50",
  instantHoverMotionClass,
);

/** Diffuse shadow for light-mode overlays / elevated surfaces; do not enlarge in dark mode — callers pair it with dark:shadow-* */
export const DESKTOP_OVERLAY_LIGHT_SHADOW = "shadow-[0_2px_20px_-4px_rgb(0_0_0/0.06)]";

/** Elevated surface shadow: light-mode diffuse + dark-mode keeps sm (Composer / Changes / message bubbles, etc.) */
export const DESKTOP_ELEVATION_SHADOW_SM = `${DESKTOP_OVERLAY_LIGHT_SHADOW} dark:shadow-sm`;

/**
 * In-app frosted surfaces. The rule in theme.css listens for
 * `prefers-reduced-transparency: reduce` and, when it matches, paints an opaque
 * theme background and clears CSS backdrop-blur. Compose this onto future
 * in-app translucent overlays. Native window material does not use it.
 */
export const DESKTOP_REDUCED_TRANSPARENCY_OPAQUE_CLASS = "spirit-reduced-transparency-opaque";

/**
 * Translucent background of the Composer input; shared source for non-translucency overlays.
 * Uses `--composer-surface` (`--background` in light, `#0c0c0c` in dark) with `backdrop-blur-xl`
 * and high fill opacity so underlying body text reads only as a faint veil and colored
 * content in dark mode stays restrained, while dark rest lands at `#0a0a0a` on `#000000`
 * (matching `--settings-card-fill`).
 */
export const DESKTOP_COMPOSER_SURFACE_BACKDROP = [
  "bg-composer-surface/92 backdrop-blur-xl supports-[backdrop-filter]:bg-composer-surface/85",
  DESKTOP_REDUCED_TRANSPARENCY_OPAQUE_CLASS,
].join(" ");

/**
 * Translucent Composer tint when translucency is on (no CSS blur stacked, letting the
 * window-level system material show through).
 * Message bleed-through is clipped by the viewport shape mask; uses `--content-translucent-fill`
 * (light /30, dark /10) to match settings cards under All-mode translucency.
 */
export const DESKTOP_COMPOSER_SURFACE_TRANSLUCENCY_TINT = "bg-content-translucent-fill";

/** Composer dock family edge at rest (input surface, stacked TODO / approval cards, floating pills) */
export const DESKTOP_COMPOSER_EDGE = "border border-composer-edge";

/** Interactive edge step for family members with hover (input surface also adds focus-within) */
export const DESKTOP_COMPOSER_EDGE_HOVER = "hover:border-composer-edge-hover";

/** Translucent tint under translucency; keeps the glassmorphism look when off */
export function desktopComposerSurfaceBackdropClass(useTranslucency: boolean): string {
  return useTranslucency
    ? DESKTOP_COMPOSER_SURFACE_TRANSLUCENCY_TINT
    : DESKTOP_COMPOSER_SURFACE_BACKDROP;
}

/**
 * Translucent frosted glass backdrop for floating Composer surfaces overlaid directly on
 * unclipped scrollable content (e.g. fullscreen workspace tools panel): preserves All-mode
 * translucency lightness while always applying CSS `backdrop-blur-xl` so scrolling content
 * softly blurs behind the surface.
 */
export const DESKTOP_FLOATING_COMPOSER_SURFACE_TRANSLUCENCY_BACKDROP = [
  "bg-background/65 backdrop-blur-xl supports-[backdrop-filter]:bg-background/48",
  "content-translucent:bg-background/65 content-translucent:supports-[backdrop-filter]:bg-background/48",
  DESKTOP_REDUCED_TRANSPARENCY_OPAQUE_CLASS,
].join(" ");

/** Floating Composer backdrop: translucent frosted glass in All mode, standard frosted glass in Sidebar/Off modes. */
export function desktopFloatingComposerSurfaceBackdropClass(useTranslucency: boolean): string {
  return useTranslucency
    ? DESKTOP_FLOATING_COMPOSER_SURFACE_TRANSLUCENCY_BACKDROP
    : DESKTOP_COMPOSER_SURFACE_BACKDROP;
}

/** Composer pill (Changes, etc.): border / hover / shadow aligned with the input; background switches with translucency */
export function desktopComposerChipSurfaceClass(useTranslucency: boolean): string {
  return [
    DESKTOP_COMPOSER_EDGE,
    DESKTOP_COMPOSER_EDGE_HOVER,
    DESKTOP_ELEVATION_SHADOW_SM,
    desktopComposerSurfaceBackdropClass(useTranslucency),
  ].join(" ");
}

/** Floating Composer pill (Changes, etc.) over unclipped scrollable surfaces: always includes backdrop blur. */
export function desktopFloatingComposerChipSurfaceClass(useTranslucency: boolean): string {
  return [
    DESKTOP_COMPOSER_EDGE,
    DESKTOP_COMPOSER_EDGE_HOVER,
    DESKTOP_ELEVATION_SHADOW_SM,
    desktopFloatingComposerSurfaceBackdropClass(useTranslucency),
  ].join(" ");
}

export const DESKTOP_GIT_ACTION_BTN = cn("border-r-0 shadow-none", instantHoverMotionClass);

/** Middle vertical line of the Git ButtonGroup (`ButtonGroupSeparator`); geometry only, color is `bg-outline-border` */
export const DESKTOP_GIT_ACTION_SPLIT = cn(
  "!my-0 !mx-0 h-auto w-px min-w-px max-w-px shrink-0 self-stretch !border-0 !bg-outline-border !p-0",
);

/** Dropdown trigger on the right side of the Git ButtonGroup */
export const DESKTOP_GIT_ACTION_MENU_TRIGGER = cn(
  DESKTOP_GIT_ACTION_BTN,
  "w-6 min-w-6 max-w-6 rounded-l-none rounded-r-md px-0",
);
