import { useEffect, useRef, useState } from "react";

import { readSidebarScrollEdgeFades, type SidebarScrollEdgeFades } from "./sidebar-styles.js";

export function useSidebarScrollFade(suppressScrollFade: boolean, layoutKey: string) {
  const scrollFadeRegionRef = useRef<HTMLDivElement>(null);
  const [scrollFadeResult, setScrollFadeResult] = useState<{
    key: string;
    fades: SidebarScrollEdgeFades;
  } | null>(null);

  const scrollEdgeFades = suppressScrollFade
    ? { top: false, bottom: false }
    : scrollFadeResult?.key === layoutKey
      ? scrollFadeResult.fades
      : { top: false, bottom: false };

  useEffect(() => {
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
      setScrollFadeResult({
        key: layoutKey,
        fades: readSidebarScrollEdgeFades(viewport),
      });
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
