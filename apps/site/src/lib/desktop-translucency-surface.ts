/** Main content background opacity when translucency is on (tint only; no extra CSS backdrop-blur). */
const DESKTOP_TRANSLUCENCY_CONTENT_TINT_CLASS = "bg-background/70";

/** Diffuse shadow for light-mode overlays / elevated surfaces; do not enlarge in dark mode — callers add dark:shadow-* */
const DESKTOP_OVERLAY_LIGHT_SHADOW = "shadow-[0_2px_20px_-4px_rgb(0_0_0/0.06)]";

/** Elevated surface shadow: light diffuse + dark keeps sm (Composer / message bubbles etc.) */
export const DESKTOP_ELEVATION_SHADOW_SM = `${DESKTOP_OVERLAY_LIGHT_SHADOW} dark:shadow-sm`;

/** Workspace browser page slot: slightly more opaque than the main area to reduce WebView show-through flicker. */
const DESKTOP_TRANSLUCENCY_BROWSER_TINT_CLASS = "bg-background/80";

/** Workspace panel selected tab: blends into the panel background. */
const DESKTOP_TRANSLUCENCY_WORKSPACE_TAB_SELECTED_TINT_CLASS = "bg-background/60";

const SOLID_BACKGROUND_CLASS = "bg-background";

/** Main content outer layer: translucent theme tint under translucency, otherwise a solid background. */
export function desktopTranslucencyTintClass(useTranslucency: boolean): string {
  return useTranslucency ? DESKTOP_TRANSLUCENCY_CONTENT_TINT_CLASS : SOLID_BACKGROUND_CLASS;
}

/** Workspace browser fullscreen page slot. */
export function desktopTranslucencyBrowserTintClass(useTranslucency: boolean): string {
  return useTranslucency ? DESKTOP_TRANSLUCENCY_BROWSER_TINT_CLASS : SOLID_BACKGROUND_CLASS;
}

/** Workspace panel selected tab: light tint under translucency to blend into the panel background. */
export function desktopTranslucencyWorkspaceTabSelectedClass(useTranslucency: boolean): string {
  return useTranslucency
    ? DESKTOP_TRANSLUCENCY_WORKSPACE_TAB_SELECTED_TINT_CLASS
    : SOLID_BACKGROUND_CLASS;
}
