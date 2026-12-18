import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { EXTENSION_PAGE_VIEWPORT, type ExtensionPageIdentity } from "@/lib/extension-page-frame";

function readInset(element: HTMLElement): string {
  const rect = element.getBoundingClientRect();
  return [rect.top, window.innerWidth - rect.right, window.innerHeight - rect.bottom, rect.left]
    .map((extent) => `${Math.max(0, extent)}px`)
    .join(" ");
}

export function hasActiveFrameGesture(frame: HTMLIFrameElement): boolean {
  return document.activeElement === frame && navigator.userActivation?.isActive === true;
}

/** Expand the same sandbox for a user-initiated modal without covering the host's title bar. */
export function useExtensionPageModal(
  frame: RefObject<HTMLIFrameElement | null>,
  identity: ExtensionPageIdentity,
  route: string,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [modal, setModal] = useState<{ route: string; inset: string } | null>(null);
  if (modal && modal.route !== route) setModal(null);
  const close = useCallback(() => setModal(null), []);
  const expanded = modal !== null;

  const toggle = useCallback(
    (open: boolean) => {
      if (!open) {
        close();
      } else if (frame.current && containerRef.current && hasActiveFrameGesture(frame.current)) {
        setModal({ route, inset: readInset(containerRef.current) });
      }
    },
    [frame, route, close],
  );

  useLayoutEffect(() => {
    if (!expanded || !containerRef.current) return;
    const measure = () => {
      if (!containerRef.current) return;
      const inset = readInset(containerRef.current);
      setModal((current) => (current && current.inset !== inset ? { ...current, inset } : current));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(containerRef.current);
    window.addEventListener("resize", measure);
    window.addEventListener("blur", close);
    document.addEventListener("visibilitychange", close);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("blur", close);
      document.removeEventListener("visibilitychange", close);
    };
  }, [expanded, close]);

  const inset = modal?.inset;
  const sendViewport = useCallback(() => {
    frame.current?.contentWindow?.postMessage(
      {
        type: EXTENSION_PAGE_VIEWPORT,
        ...identity,
        inset,
        width: window.innerWidth,
        height: window.innerHeight,
      },
      "*",
    );
  }, [frame, identity, inset]);

  useLayoutEffect(() => {
    sendViewport();
    window.addEventListener("resize", sendViewport);
    return () => window.removeEventListener("resize", sendViewport);
  }, [sendViewport]);

  return { containerRef, toggle, close, sendViewport, chromeHeight: inset?.split(" ")[0] };
}
