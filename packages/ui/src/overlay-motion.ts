import { cn } from "./cn.js";

export const OVERLAY_CLOSE_MS = 100;

export function runAfterOverlayClose(action: () => void): void {
  window.setTimeout(action, OVERLAY_CLOSE_MS);
}

export type AnchoredOverlayKind =
  | "popover"
  | "dropdown-menu"
  | "select"
  | "hover-card"
  | "context-menu"
  | "menubar";

// The SDK positions the animated element itself. A transition on top or left
// would pull a filtered list away from its trigger while the results shrink.
const OPEN = "animation-duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95";

const CLOSE = "data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95";

const SIDE_SLIDE =
  "data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2";

export function anchoredOverlayMotion(kind: AnchoredOverlayKind): string {
  // SDK positioning variables are non-inheriting. Descendant scrollports also need the height.
  return cn(
    // Keep a new portal out of flex layout before the SDK positions it.
    // A closing tooltip can snapshot its trigger during this same commit.
    "fixed",
    "[--overlay-height:var(--available-height,100dvh)]",
    OPEN,
    kind !== "menubar" && CLOSE,
    SIDE_SLIDE,
    "origin-(--transform-origin)",
  );
}

// The SDK keeps both surfaces mounted until descendant animations finish.
// Hold the transparent exit frame even when a child outlasts the modal.
export const modalOverlayMotion =
  "duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 data-closed:fill-mode-forwards";

export const modalContentMotion = cn(
  modalOverlayMotion,
  "data-open:zoom-in-95 data-closed:zoom-out-95",
);
