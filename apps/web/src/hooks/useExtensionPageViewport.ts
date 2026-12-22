import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { EXTENSION_PAGE_VIEWPORT, type ExtensionPageIdentity } from "@/lib/extension-page-frame";

function readViewport(element: HTMLElement) {
  const { innerWidth: width, innerHeight: height } = window;
  const rect = element.getBoundingClientRect();
  const inset = [rect.top, width - rect.right, height - rect.bottom, rect.left]
    .map((extent) => `${Math.max(0, extent)}px`)
    .join(" ");
  return { width, height, inset };
}

export function useExtensionPageViewport(
  frame: RefObject<HTMLIFrameElement | null>,
  identity: ExtensionPageIdentity,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<ReturnType<typeof readViewport>>();

  // Resize and postMessage are not atomic. Keep the iframe in window coordinates
  // and change only its clip when the window overlay changes.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const next = readViewport(container);
      setViewport((prev) =>
        prev?.width === next.width && prev.height === next.height && prev.inset === next.inset
          ? prev
          : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    // Moving the sidebar to the opposite edge can leave the container size unchanged.
    const direction = new MutationObserver(measure);
    direction.observe(document.documentElement, { attributes: true, attributeFilter: ["dir"] });
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      direction.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const sendViewport = useCallback(() => {
    if (!viewport) return;
    frame.current?.contentWindow?.postMessage(
      { type: EXTENSION_PAGE_VIEWPORT, ...identity, ...viewport },
      "*",
    );
  }, [frame, identity, viewport]);

  useLayoutEffect(sendViewport, [sendViewport]);

  return { containerRef, sendViewport, inset: viewport?.inset };
}
