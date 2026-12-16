import { useState } from "react";
import type { BrowserPickerTarget } from "@/lib/design-mode-demo-state";
import {
  PICKER_OVERLAY_BACKGROUND,
  PICKER_OVERLAY_BORDER_RADIUS,
  PICKER_OVERLAY_RING,
  PICKER_OVERLAY_TRANSITION_MS,
} from "@/lib/browser-element-picker-styles";
import { cn } from "@spiritagent/ui/cn";

type BrowserElementPickerOverlayProps = {
  targetRects: Partial<Record<BrowserPickerTarget, DOMRect>>;
  hoverTarget: BrowserPickerTarget | null;
  selectedTarget: BrowserPickerTarget | null;
  visible: boolean;
};

export function BrowserElementPickerOverlay({
  targetRects,
  hoverTarget,
  selectedTarget,
  visible,
}: BrowserElementPickerOverlayProps) {
  const [lastRect, setLastRect] = useState<DOMRect | undefined>(undefined);
  const activeTarget = selectedTarget ?? hoverTarget;
  const rect = visible && activeTarget ? targetRects[activeTarget] : undefined;

  if (!visible) {
    if (lastRect !== undefined) {
      setLastRect(undefined);
    }
    return null;
  }

  if (rect && rect !== lastRect) {
    setLastRect(rect);
  }

  const frameRect = rect ?? lastRect;

  return (
    <div
      aria-hidden
      className={cn(
        "pointer-events-none absolute z-20",
        selectedTarget ? "transition-none" : "transition-[left,top,width,height,opacity]",
      )}
      style={{
        left: frameRect ? `${frameRect.left}px` : undefined,
        top: frameRect ? `${frameRect.top}px` : undefined,
        width: frameRect ? `${frameRect.width}px` : undefined,
        height: frameRect ? `${frameRect.height}px` : undefined,
        opacity: rect ? 1 : 0,
        boxShadow: PICKER_OVERLAY_RING,
        background: PICKER_OVERLAY_BACKGROUND,
        borderRadius: PICKER_OVERLAY_BORDER_RADIUS,
        transitionDuration: selectedTarget ? undefined : `${PICKER_OVERLAY_TRANSITION_MS}ms`,
      }}
    />
  );
}
