export type OverlayBoxRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

const OVERLAY_RING = "inset 0 0 0 2px #60a5fa";

export const OVERLAY_RING_SHADOW = OVERLAY_RING;
export const OVERLAY_FILL = "rgba(147,197,253,0.15)";

export function applyOverlayBoxGeometry(el: HTMLElement, rect: OverlayBoxRect): void {
  el.style.left = `${rect.x}px`;
  el.style.top = `${rect.y}px`;
  el.style.width = `${rect.width}px`;
  el.style.height = `${rect.height}px`;
  el.style.boxShadow = OVERLAY_RING;
  el.style.background = OVERLAY_FILL;
  el.style.borderRadius = "2px";
}

export function applyOverlayBox(el: HTMLElement, rect: OverlayBoxRect): void {
  applyOverlayBoxGeometry(el, rect);
  el.style.opacity = "1";
}

export function hideOverlayBox(el: HTMLElement): void {
  el.style.opacity = "0";
}
