import { useSyncExternalStore } from "react";

import { COMPACT_VIEWPORT_BREAKPOINT_PX, isCompactViewportWidth } from "@/lib/layout-prefs";

const DEFAULT_VIEWPORT_WIDTH_PX = 1200;
const COMPACT_VIEWPORT_MEDIA_QUERY = `(max-width: ${COMPACT_VIEWPORT_BREAKPOINT_PX - 0.02}px)`;

function readViewportWidthPx(): number {
  if (typeof window === "undefined") {
    return DEFAULT_VIEWPORT_WIDTH_PX;
  }
  return window.innerWidth > 0 ? window.innerWidth : DEFAULT_VIEWPORT_WIDTH_PX;
}

function getCompactViewportMediaQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }
  return window.matchMedia(COMPACT_VIEWPORT_MEDIA_QUERY);
}

// Tracks live matchMedia "change" events so browser- or mock-driven media-query transitions stay
// authoritative while jsdom resize-only environments (with static matchMedia stubs) fall back to
// window.innerWidth. Cleared when the last subscriber unmounts so tests never leak state.
let activeCompactSubscribers = 0;
let lastMediaQueryMatch: boolean | null = null;

function readCompactViewport(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  if (lastMediaQueryMatch !== null) {
    return lastMediaQueryMatch;
  }
  const mediaQuery = getCompactViewportMediaQuery();
  if (mediaQuery?.matches) {
    return true;
  }
  return isCompactViewportWidth(readViewportWidthPx());
}

function subscribeCompactViewport(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  activeCompactSubscribers += 1;
  const mediaQuery = getCompactViewportMediaQuery();
  let lastCompact = readCompactViewport();

  const onMediaChange = (event: MediaQueryListEvent) => {
    lastMediaQueryMatch = typeof event?.matches === "boolean" ? event.matches : mediaQuery!.matches;
    const nextCompact = readCompactViewport();
    if (nextCompact !== lastCompact) {
      lastCompact = nextCompact;
      callback();
    }
  };

  const onResize = () => {
    // Once a live matchMedia "change" event has fired, matchMedia is authoritative and resize
    // events must not revert it via integer innerWidth (e.g. under fractional page zoom).
    if (lastMediaQueryMatch !== null) {
      return;
    }
    const nextCompact = readCompactViewport();
    if (nextCompact !== lastCompact) {
      lastCompact = nextCompact;
      callback();
    }
  };

  mediaQuery?.addEventListener?.("change", onMediaChange);
  window.addEventListener("resize", onResize);
  return () => {
    mediaQuery?.removeEventListener?.("change", onMediaChange);
    window.removeEventListener("resize", onResize);
    activeCompactSubscribers = Math.max(0, activeCompactSubscribers - 1);
    if (activeCompactSubscribers === 0) {
      lastMediaQueryMatch = null;
    }
  };
}

function subscribeViewportWidth(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  let rafId: number | null = null;
  let lastCompact = isCompactViewportWidth(readViewportWidthPx());

  const cancelScheduled = () => {
    if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const flushNow = () => {
    cancelScheduled();
    lastCompact = isCompactViewportWidth(readViewportWidthPx());
    callback();
  };

  const onResize = () => {
    const nextCompact = isCompactViewportWidth(readViewportWidthPx());
    // Flush synchronously across breakpoint crossings so width-derived chrome stays in lockstep
    // with useCompactViewport(), while rAF-coalescing continuous non-crossing resize pixels.
    if (nextCompact !== lastCompact || typeof window.requestAnimationFrame !== "function") {
      flushNow();
      return;
    }
    if (rafId === null) {
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        lastCompact = isCompactViewportWidth(readViewportWidthPx());
        callback();
      });
    }
  };

  const mediaQuery = getCompactViewportMediaQuery();
  window.addEventListener("resize", onResize);
  mediaQuery?.addEventListener?.("change", flushNow);
  return () => {
    cancelScheduled();
    window.removeEventListener("resize", onResize);
    mediaQuery?.removeEventListener?.("change", flushNow);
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
  return useSyncExternalStore(subscribeCompactViewport, readCompactViewport, () => false);
}
