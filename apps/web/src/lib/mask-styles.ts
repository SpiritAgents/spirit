import type { CSSProperties } from "react";

/**
 * Session list static inset. Top is the remainder after the nav group's own
 * `pb-1.5` (same step as the nav `gap`); bottom stays the sole gap above Settings.
 * Scrolls away under the fade mask.
 */
export const sidebarSessionsScrollInsetClass = "pt-4 pb-6";

/** List bottom-edge fade-out: shares `--chrome-mask-bottom-alpha` and the 150ms transition with thread-sidebar. */
const LIST_BOTTOM_SCROLL_FADE_MASK =
  "linear-gradient(to bottom, black calc(100% - 56px), rgb(0 0 0 / var(--chrome-mask-bottom-alpha)) 100%)";

/** The bottom-edge fade-out is visible when `hasMoreBelow` is true; it fades away when scrolled to the bottom. */
export function bottomScrollFadeMaskStyle(
  hasMoreBelow: boolean,
  options?: { animate?: boolean },
): CSSProperties {
  return {
    "--chrome-mask-bottom-alpha": hasMoreBelow ? "0" : "1",
    maskImage: LIST_BOTTOM_SCROLL_FADE_MASK,
    WebkitMaskImage: LIST_BOTTOM_SCROLL_FADE_MASK,
    ...(options?.animate !== false ? { transition: "--chrome-mask-bottom-alpha 150ms" } : {}),
  } as CSSProperties;
}

/** Shared fade length: Marketplace sticky header and thread-sidebar scroll edges. */
export const SCROLL_EDGE_FADE_PX = 32;

/**
 * Top-edge fade-out below a top-docked header: same alpha-mask approach as the onboarding
 * connect list's bottom fade, shifted down by the header band (`bandHeightPx`). Content
 * fades out toward the header instead of being covered by a painted shadow, so the window
 * system material stays visible through it. `active` animates via the registered custom
 * property (150ms fade in/out).
 */
export function topScrollFadeMaskStyle(
  active: boolean,
  options?: { bandHeightPx?: number; fadePx?: number; animate?: boolean },
): CSSProperties {
  const band = Math.max(0, options?.bandHeightPx ?? 0);
  const fade = options?.fadePx ?? SCROLL_EDGE_FADE_PX;
  const maskImage = `linear-gradient(to bottom, rgb(0 0 0 / 0) ${band}px, rgb(0 0 0 / var(--list-mask-top-alpha)) ${band}px, rgb(0 0 0 / 1) calc(${band}px + ${fade}px))`;
  return {
    "--list-mask-top-alpha": active ? "0" : "1",
    maskImage,
    WebkitMaskImage: maskImage,
    ...(options?.animate !== false ? { transition: "--list-mask-top-alpha 150ms" } : {}),
  } as CSSProperties;
}

/**
 * Left-edge geometric occlusion mask for the compact floating sidebar under Sidebar/All
 * system translucency. Clips the underlying content layer and dimmed backdrop behind the
 * drawer so native window material (Vibrancy / Glass / Mica) shows through the translucent
 * sidebar tint instead of overlapping conversation or settings content beneath it. Uses
 * compositor-only `clip-path: inset` (same rationale as `scroll-top-band-occlusion.ts`) so
 * it interpolates on the exact 300ms curve as the drawer width with zero re-raster lag.
 */
export function overlaySidebarTranslucencyMaskStyle(
  open: boolean,
  drawerWidth: string,
  rtl = false,
): CSSProperties {
  const inset = open ? drawerWidth : "0px";
  return {
    clipPath: rtl ? `inset(0px ${inset} 0px 0px)` : `inset(0px 0px 0px ${inset})`,
  };
}
