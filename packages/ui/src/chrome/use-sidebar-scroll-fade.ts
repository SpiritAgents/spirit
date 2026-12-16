import { useLayoutEffect, useRef, useState } from "react";

import { readSidebarScrollEdgeFades, type SidebarScrollEdgeFades } from "./sidebar-styles.js";

const NO_SCROLL_EDGE_FADES: SidebarScrollEdgeFades = { top: false, bottom: false };

export function useSidebarScrollFade(suppressScrollFade: boolean, layoutKey: string) {
  const scrollFadeRegionRef = useRef<HTMLDivElement>(null);
  const [scrollFadeResult, setScrollFadeResult] = useState<{
    key: string;
    fades: SidebarScrollEdgeFades;
  } | null>(null);

  const scrollEdgeFades = suppressScrollFade
    ? NO_SCROLL_EDGE_FADES
    : scrollFadeResult?.key === layoutKey
      ? scrollFadeResult.fades
      : NO_SCROLL_EDGE_FADES;

  useLayoutEffect(() => {
    if (suppressScrollFade) {
      return;
    }
    const region = scrollFadeRegionRef.current;
    if (!region) {
      return;
    }

    const viewport = region.querySelector("[data-radix-scroll-area-viewport]");
    if (!(viewport instanceof HTMLElement)) {
      return;
    }

    const syncScrollEdgeFades = () => {
      const next = readSidebarScrollEdgeFades(viewport);
      setScrollFadeResult((prev) =>
        prev?.key === layoutKey && prev.fades.top === next.top && prev.fades.bottom === next.bottom
          ? prev
          : { key: layoutKey, fades: next },
      );
    };

    syncScrollEdgeFades();
    viewport.addEventListener("scroll", syncScrollEdgeFades, { passive: true });
    const resizeObserver = new ResizeObserver(syncScrollEdgeFades);
    resizeObserver.observe(viewport);
    const scrollContent = viewport.firstElementChild;
    if (scrollContent instanceof Element) {
      resizeObserver.observe(scrollContent);
    }

    return () => {
      viewport.removeEventListener("scroll", syncScrollEdgeFades);
      resizeObserver.disconnect();
    };
  }, [suppressScrollFade, layoutKey]);

  return { scrollFadeRegionRef, scrollEdgeFades };
}
