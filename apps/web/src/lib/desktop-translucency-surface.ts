export const DESKTOP_TRANSLUCENCY_CONTENT_TINT_CLASS = "bg-background/70";

export {
  DESKTOP_COMPOSER_EDGE,
  DESKTOP_ELEVATION_SHADOW_SM,
  DESKTOP_OVERLAY_LIGHT_SHADOW,
  desktopComposerChipSurfaceClass,
  desktopComposerSurfaceBackdropClass,
  desktopFloatingComposerChipSurfaceClass,
  desktopFloatingComposerSurfaceBackdropClass,
} from "@spiritagent/ui/chrome";

/** Sidebar: a light tint under translucency so the system material stays legible. */
export const DESKTOP_TRANSLUCENCY_SIDEBAR_TINT_CLASS = "bg-background/45";

const DESKTOP_TRANSLUCENCY_TITLE_BAR_TINT_CLASS = DESKTOP_TRANSLUCENCY_SIDEBAR_TINT_CLASS;

/** Workspace terminal: keeps higher opacity for ANSI legibility. */
const DESKTOP_TRANSLUCENCY_TERMINAL_TINT_CLASS = "bg-background/87";

const DESKTOP_FILES_DETAIL_PREVIEW_TINT_CLASS = "bg-background/30";

const SOLID_BACKGROUND_CLASS = "bg-background";
const TRANSPARENT_BACKGROUND_CLASS = "bg-transparent";

/**
 * Outer layer of the main content area: All-mode translucent theme tint, solid background otherwise.
 */
export function desktopTranslucencyTintClass(useTranslucency: boolean): string {
  return useTranslucency ? DESKTOP_TRANSLUCENCY_CONTENT_TINT_CLASS : SOLID_BACKGROUND_CLASS;
}

/**
 * LaunchSplash / OOBE fullscreen overlay tint.
 * On exit the whole layer (including the background tint) fades out with opacity — the
 * background itself participates in the fade, so the tint stays constant and never switches
 * to transparent mid-way.
 */
export function desktopFullscreenOverlayTintClass(useTranslucency: boolean): string {
  return useTranslucency ? DESKTOP_TRANSLUCENCY_CONTENT_TINT_CLASS : SOLID_BACKGROUND_CLASS;
}

/** Inner layer of the main content area: transparent under translucency to avoid stacking multiple alpha layers darker, solid background otherwise. */
export function desktopTranslucencyTintInnerClass(useTranslucency: boolean): string {
  return useTranslucency ? TRANSPARENT_BACKGROUND_CLASS : SOLID_BACKGROUND_CLASS;
}

export function desktopTranslucencyTerminalTintClass(useTranslucency: boolean): string {
  return useTranslucency ? DESKTOP_TRANSLUCENCY_TERMINAL_TINT_CLASS : SOLID_BACKGROUND_CLASS;
}

/** File detail preview/edit slot: transparent under translucency to avoid stacking darker with the panel tint, light tint otherwise. */
export function desktopTranslucencyFileDetailSurfaceClass(useTranslucency: boolean): string {
  return useTranslucency ? TRANSPARENT_BACKGROUND_CLASS : DESKTOP_FILES_DETAIL_PREVIEW_TINT_CLASS;
}

export function desktopTranslucencyTitleBarTintClass(useTranslucency: boolean): string {
  return useTranslucency ? DESKTOP_TRANSLUCENCY_TITLE_BAR_TINT_CLASS : "bg-chrome-background";
}
