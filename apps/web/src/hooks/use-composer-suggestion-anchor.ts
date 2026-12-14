import { useLayoutEffect, useState, type RefObject } from "react";

import type { ComposerRichInputHandle } from "@spiritagent/ui/composer";

function normalizeAnchorRect(rect: DOMRect): DOMRect {
  return new DOMRect(rect.left, rect.top, Math.max(rect.width, 1), Math.max(rect.height, 1));
}

function rectsEqual(a: DOMRect | null, b: DOMRect | null): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

function isRelevantScrollTarget(
  target: EventTarget | null,
  composerElement: HTMLElement | null,
): boolean {
  if (!target || target === window || target === document) {
    return true;
  }
  if (!composerElement || !(target instanceof Node)) {
    return false;
  }
  return composerElement.contains(target) || target.contains(composerElement);
}

export function useComposerSuggestionAnchor(
  richInputRef: RefObject<ComposerRichInputHandle | null>,
  plainTextOffset: number | null,
  composerFallbackRef: RefObject<HTMLElement | null>,
): DOMRect | null {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);

  useLayoutEffect(() => {
    if (plainTextOffset === null) {
      return;
    }

    let frameId: number | null = null;

    const updateAnchor = () => {
      const caretRect = richInputRef.current?.getPlainTextCaretClientRect(plainTextOffset);
      const nextAnchor = caretRect
        ? normalizeAnchorRect(caretRect)
        : (() => {
            const fallback = composerFallbackRef.current?.getBoundingClientRect();
            return fallback ? new DOMRect(fallback.left, fallback.bottom - 1, 1, 1) : null;
          })();
      setAnchor((current) => (rectsEqual(current, nextAnchor) ? current : nextAnchor));
    };

    const scheduleUpdate = () => {
      if (frameId !== null) {
        return;
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        updateAnchor();
      });
    };

    const handleScroll = (event: Event) => {
      if (!isRelevantScrollTarget(event.target, composerFallbackRef.current)) {
        return;
      }
      scheduleUpdate();
    };

    updateAnchor();
    window.addEventListener("resize", scheduleUpdate);
    window.addEventListener("scroll", handleScroll, { capture: true, passive: true });

    let resizeObserver: ResizeObserver | null = null;
    const composerElement = composerFallbackRef.current;
    if (composerElement && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleUpdate);
      let current: HTMLElement | null = composerElement;
      while (current && current !== document.documentElement) {
        resizeObserver.observe(current);
        current = current.parentElement;
      }
    }

    return () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("scroll", handleScroll, { capture: true });
      resizeObserver?.disconnect();
    };
  }, [composerFallbackRef, plainTextOffset, richInputRef]);

  return plainTextOffset === null ? null : anchor;
}
