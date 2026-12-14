import { useSyncExternalStore } from "react";

import { COMPACT_VIEWPORT_BREAKPOINT_PX, isCompactViewportWidth } from "@/lib/layout-prefs";

const DEFAULT_VIEWPORT_WIDTH_PX = 1200;

function readViewportWidthPx(): number {
  if (typeof window === "undefined") {
    return DEFAULT_VIEWPORT_WIDTH_PX;
  }
  return window.innerWidth > 0 ? window.innerWidth : DEFAULT_VIEWPORT_WIDTH_PX;
}

function subscribeViewportWidth(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  window.addEventListener("resize", callback);
  const mediaQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia(`(max-width: ${COMPACT_VIEWPORT_BREAKPOINT_PX - 1}px)`)
      : null;
  mediaQuery?.addEventListener?.("change", callback);
  return () => {
    window.removeEventListener("resize", callback);
    mediaQuery?.removeEventListener?.("change", callback);
  };
}

export function useViewportWidth(): number {
  return useSyncExternalStore(
    subscribeViewportWidth,
    readViewportWidthPx,
    () => DEFAULT_VIEWPORT_WIDTH_PX,
  );
}

export function useCompactViewport(): boolean {
  return isCompactViewportWidth(useViewportWidth());
}
