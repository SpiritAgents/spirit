import { useCallback, useRef } from "react";
import { observeListWheelHover } from "@spiritagent/ui/rendering/list-wheel-hover";

// Radix mounts and unmounts dialog content independently of the picker.
export function useCommandListWheelHover() {
  const detachRef = useRef<(() => void) | null>(null);

  return useCallback((list: HTMLElement | null) => {
    detachRef.current?.();
    detachRef.current = list ? observeListWheelHover(list, "[cmdk-item]") : null;
  }, []);
}
