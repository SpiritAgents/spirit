export type OverlayBoxRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export function applyOverlayBoxGeometry(el: HTMLElement, rect: OverlayBoxRect): void {
  el.style.left = `${rect.x}px`;
  el.style.top = `${rect.y}px`;
  el.style.width = `${rect.width}px`;
  el.style.height = `${rect.height}px`;
  el.style.boxShadow = "var(--selection-overlay-ring)";
  el.style.background = "var(--selection-overlay-fill)";
  el.style.borderRadius = "2px";
}

export function applyOverlayBox(el: HTMLElement, rect: OverlayBoxRect): void {
  applyOverlayBoxGeometry(el, rect);
  el.style.opacity = "1";
}

export function hideOverlayBox(el: HTMLElement): void {
  el.style.opacity = "0";
}
