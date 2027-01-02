import { useCallback, type Ref, type RefCallback } from "react";

import { observeListWheelHover } from "../rendering/list-wheel-hover.js";

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void | (() => void) {
  if (typeof ref === "function") return ref(value);
  if (ref) ref.current = value;
}

/**
 * Attach `observeListWheelHover` to a scrollable list/menu element while
 * preserving any forwarded ref. Pass a stable `isActive` function (e.g. a
 * module-level helper) so the callback does not reattach on every render.
 */
export function useWheelHoverRef<T extends HTMLElement>(
  forwardedRef: Ref<T> | undefined,
  itemSelector: string,
  isActive?: (item: Element) => boolean,
): RefCallback<T> {
  return useCallback(
    (node) => {
      const forwardCleanup = assignRef(forwardedRef, node);
      const stopHover = node ? observeListWheelHover(node, itemSelector, isActive) : undefined;
      return () => {
        stopHover?.();
        if (typeof forwardCleanup === "function") forwardCleanup();
        else assignRef(forwardedRef, null);
      };
    },
    [forwardedRef, itemSelector, isActive],
  );
}
